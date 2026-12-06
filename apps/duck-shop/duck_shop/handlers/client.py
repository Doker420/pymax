"""Клиентские хендлеры: меню, каталог, пополнение, покупка, «Я оплатил»."""

from __future__ import annotations

import logging

from aiogram import F, Router
from aiogram.filters import Command, CommandStart
from aiogram.fsm.context import FSMContext
from aiogram.fsm.state import State, StatesGroup
from aiogram.types import CallbackQuery, Message

from .. import keyboards, texts, ui
from ..config import Config
from ..db import Database
from ..domain import cart as cart_tokens
from ..domain import catalog, requests as rq
from ..domain import users as users_domain
from ..domain.errors import TopupBlocked
from ..money import AmountError, fmt_rub, parse_amount

log = logging.getLogger(__name__)


class TopupForm(StatesGroup):
    amount = State()


def _is_blocked(user) -> bool:
    return bool(user and user["is_blocked"])


async def _menu(message: Message, db: Database, user) -> None:
    balance = await rq.get_balance(db, int(user["tg_id"]))
    await message.answer(texts.menu_text(user, balance), reply_markup=keyboards.main_menu())


def build_router(db: Database, cfg: Config) -> Router:
    router = Router(name="client")
    router.message.filter(F.chat.type == "private")
    router.callback_query.filter(F.message.chat.type == "private")

    @router.message(CommandStart())
    async def start(message: Message, state: FSMContext) -> None:
        await state.clear()
        user = await rq.ensure_user(db, message.from_user.id, message.from_user.username)
        await message.answer(texts.START, reply_markup=keyboards.main_menu())
        await _menu(message, db, user)

    @router.message(Command("help"))
    async def help_cmd(message: Message) -> None:
        await message.answer(texts.HELP)

    @router.message(Command("cancel"))
    async def cancel_cmd(message: Message, state: FSMContext) -> None:
        await state.clear()
        user = await rq.ensure_user(db, message.from_user.id, message.from_user.username)
        await _menu(message, db, user)

    @router.callback_query(F.data == "menu:main")
    async def menu_main(cb: CallbackQuery, state: FSMContext) -> None:
        await state.clear()
        user = await rq.ensure_user(db, cb.from_user.id, cb.from_user.username)
        balance = await rq.get_balance(db, int(user["tg_id"]))
        await cb.message.edit_text(texts.menu_text(user, balance), reply_markup=keyboards.main_menu())
        await cb.answer()

    @router.callback_query(F.data == "menu:help")
    async def menu_help(cb: CallbackQuery) -> None:
        await cb.message.answer(texts.HELP)
        await cb.answer()

    @router.callback_query(F.data == "menu:catalog")
    async def menu_catalog(cb: CallbackQuery) -> None:
        user = await rq.ensure_user(db, cb.from_user.id, cb.from_user.username)
        if _is_blocked(user):
            await cb.answer("Аккаунт заблокирован", show_alert=True)
            return
        products = await catalog.list_products(db)
        if not products:
            await cb.message.edit_text(
                "🛍 Каталог пока пуст.", reply_markup=keyboards.main_menu()
            )
        else:
            await cb.message.edit_text(
                "🛍 <b>Каталог</b>\n\nВыберите товар:", reply_markup=keyboards.catalog(products)
            )
        await cb.answer()

    @router.callback_query(F.data.startswith("prod:"))
    async def product_view(cb: CallbackQuery) -> None:
        product_id = int(cb.data.split(":", 1)[1])
        product = await catalog.get_product(db, product_id)
        if product is None:
            await cb.answer("Товар недоступен", show_alert=True)
            return
        stock = await catalog.stock_of(db, product_id)
        if stock == 0:
            await cb.message.edit_text(
                f"🛍 <b>{product['title']}</b>\n\nНет в наличии.", reply_markup=keyboards.catalog(
                    await catalog.list_products(db)
                )
            )
        else:
            await cb.message.edit_text(
                texts.product_card(product, stock),
                reply_markup=keyboards.product_card(product_id, int(product["price_kop"])),
            )
        await cb.answer()

    @router.callback_query(F.data.startswith("buy:"))
    async def buy(cb: CallbackQuery) -> None:
        product_id = int(cb.data.split(":", 1)[1])
        user = await rq.ensure_user(db, cb.from_user.id, cb.from_user.username)
        if _is_blocked(user):
            await cb.answer("Аккаунт заблокирован", show_alert=True)
            return
        product = await catalog.get_product(db, product_id)
        if product is None:
            await cb.answer("Товар недоступен", show_alert=True)
            return

        balance = await rq.get_balance(db, int(user["tg_id"]))
        if balance >= int(product["price_kop"]):
            try:
                result = await catalog.buy_cart(db, cfg, int(user["tg_id"]), [(product_id, 1)])
            except catalog.OutOfStock:
                await cb.answer("Товар закончился", show_alert=True)
                return
            except catalog.InsufficientFunds:
                result = None
            except catalog.LimitExceeded as exc:
                await cb.answer(str(exc), show_alert=True)
                return
            except catalog.CatalogError as exc:
                log.info("Мгновенная покупка не удалась: %s", exc)
                result = None
            if result is not None:
                await cb.message.edit_text(
                    texts.cart_success(result), reply_markup=keyboards.main_menu()
                )
                await ui.deliver_purchase(cb.bot, cfg, db, user, result)
                await cb.answer("Готово")
                return

        try:
            request = await rq.create_purchase(db, cfg, int(user["tg_id"]), product)
        except rq.LimitExceeded:
            await cb.answer("У вас уже есть активная заявка", show_alert=True)
            return
        except rq.DomainError as exc:
            await cb.answer(str(exc), show_alert=True)
            return

        await cb.message.edit_text(
            texts.request_created(request, product), reply_markup=keyboards.main_menu()
        )
        await ui.post_card(cb.bot, cfg, db, int(request["id"]))
        await cb.answer("Заявка отправлена менеджеру")

    @router.callback_query(F.data == "cart:preview")
    async def cart_preview(cb: CallbackQuery) -> None:
        user = await rq.ensure_user(db, cb.from_user.id, cb.from_user.username)
        if _is_blocked(user):
            await cb.answer("Аккаунт заблокирован", show_alert=True)
            return

        products = await catalog.list_products(db)
        stocks = await catalog.stock_map(db)
        items = []
        for product in products:
            free = stocks.get(int(product["id"]), 0)
            qty = min(free, cfg.max_qty_per_sku)
            if qty <= 0:
                continue
            items.append(
                {
                    "id": int(product["id"]),
                    "title": str(product["title"]),
                    "qty": qty,
                    "amount_kop": int(product["price_kop"]) * qty,
                }
            )
        if not items:
            await cb.answer("Витрина пуста", show_alert=True)
            return

        total = sum(item["amount_kop"] for item in items)
        balance = await rq.get_balance(db, int(user["tg_id"]))

        if total > cfg.max_order_kop:
            await cb.message.edit_text(
                texts.cart_limits(cfg), reply_markup=keyboards.main_menu()
            )
            await cb.answer()
            return

        token = await cart_tokens.create_token(
            db, int(user["tg_id"]), [(item["id"], item["qty"]) for item in items]
        )
        markup = (
            keyboards.cart_confirm(token)
            if balance >= total
            else keyboards.main_menu()
        )
        await cb.message.edit_text(
            texts.cart_preview(items, total, balance), reply_markup=markup
        )
        await cb.answer()

    @router.callback_query(F.data.startswith("cart:ok:"))
    async def cart_ok(cb: CallbackQuery) -> None:
        token = (cb.data or "").split(":", 2)[2]
        user = await rq.ensure_user(db, cb.from_user.id, cb.from_user.username)
        if _is_blocked(user):
            await cb.answer("Аккаунт заблокирован", show_alert=True)
            return

        items = await cart_tokens.consume_token(db, token, int(user["tg_id"]))
        if items is None:
            await cb.answer("Кнопка устарела — откройте каталог заново", show_alert=True)
            return

        try:
            result = await catalog.buy_cart(db, cfg, int(user["tg_id"]), items)
        except catalog.OutOfStock as exc:
            await cb.answer(f"«{exc.title}» закончился", show_alert=True)
            await cb.message.edit_text(
                "Товар закончился, пока вы выбирали. Обновите каталог.",
                reply_markup=keyboards.main_menu(),
            )
            return
        except catalog.InsufficientFunds:
            await cb.message.edit_text(
                "Недостаточно средств на балансе. Пополните и попробуйте снова.",
                reply_markup=keyboards.main_menu(),
            )
            await cb.answer()
            return
        except catalog.LimitExceeded as exc:
            await cb.answer(str(exc), show_alert=True)
            return

        await cb.message.edit_text(
            texts.cart_success(result), reply_markup=keyboards.main_menu()
        )
        await ui.deliver_purchase(cb.bot, cfg, db, user, result)
        await cb.answer("Готово")

    @router.callback_query(F.data == "menu:topup")
    async def topup_start(cb: CallbackQuery, state: FSMContext) -> None:
        user = await rq.ensure_user(db, cb.from_user.id, cb.from_user.username)
        if _is_blocked(user):
            await cb.answer("Аккаунт заблокирован", show_alert=True)
            return
        try:
            await users_domain.check_topup_allowed(db, cfg, user)
        except TopupBlocked as exc:
            await cb.answer(str(exc), show_alert=True)
            await cb.message.answer(texts.topup_blocked_text(exc))
            return
        await state.set_state(TopupForm.amount)
        await cb.message.answer(texts.ask_amount(cfg))
        await cb.answer()

    @router.message(TopupForm.amount)
    async def topup_amount(message: Message, state: FSMContext) -> None:
        user = await rq.ensure_user(db, message.from_user.id, message.from_user.username)
        if _is_blocked(user):
            await state.clear()
            await message.answer("Аккаунт заблокирован.")
            return
        try:
            amount = parse_amount(message.text or "")
        except AmountError:
            await message.answer(texts.amount_invalid(cfg))
            return
        if not (cfg.min_topup_kop <= amount <= cfg.max_topup_kop):
            await message.answer(texts.amount_invalid(cfg))
            return

        try:
            request = await rq.create_topup(db, cfg, int(user["tg_id"]), amount)
        except TopupBlocked as exc:
            await state.clear()
            await message.answer(texts.topup_blocked_text(exc))
            return
        except rq.LimitExceeded:
            await state.clear()
            await message.answer("У вас уже есть активная заявка. Дождитесь её завершения.")
            return
        except rq.DomainError as exc:
            await message.answer(str(exc))
            return

        await state.clear()
        await message.answer(
            texts.request_created(request), reply_markup=keyboards.main_menu()
        )
        await ui.post_card(message.bot, cfg, db, int(request["id"]))

    @router.callback_query(F.data == "menu:balance")
    async def show_balance(cb: CallbackQuery) -> None:
        user = await rq.ensure_user(db, cb.from_user.id, cb.from_user.username)
        balance = await rq.get_balance(db, int(user["tg_id"]))
        await cb.message.edit_text(texts.balance_text(balance), reply_markup=keyboards.main_menu())
        await cb.answer()

    @router.callback_query(F.data == "menu:orders")
    async def show_orders(cb: CallbackQuery) -> None:
        user = await rq.ensure_user(db, cb.from_user.id, cb.from_user.username)
        rows = await rq.list_for_user(db, int(user["tg_id"]))
        await cb.message.edit_text(texts.my_requests(rows), reply_markup=keyboards.main_menu())
        await cb.answer()

    @router.callback_query(F.data.startswith("pay:"))
    async def pay_reported(cb: CallbackQuery) -> None:
        request_id = int(cb.data.split(":", 1)[1])
        try:
            request = await rq.report_paid(db, request_id, cb.from_user.id)
        except rq.InvalidTransition as exc:
            await cb.answer(str(exc), show_alert=True)
            return
        await cb.answer("Передали менеджеру")
        try:
            await cb.message.edit_reply_markup(
                reply_markup=keyboards.details_keyboard(request_id, None)
            )
        except Exception:  # сообщение могло быть старым/удалённым
            pass
        await ui.refresh_card(cb.bot, cfg, db, request_id)
        await ui.reply_to_manager(
            cb.bot, cfg, request, f"💸 Клиент #{request['id']} сообщил об оплате — сверьте поступление."
        )

    @router.callback_query(F.data.startswith("payc:"))
    async def pay_cancel(cb: CallbackQuery) -> None:
        request_id = int(cb.data.split(":", 1)[1])
        try:
            request = await rq.cancel(db, request_id, cb.from_user.id)
        except rq.InvalidTransition as exc:
            await cb.answer(str(exc), show_alert=True)
            return
        await cb.message.edit_text(texts.client_canceled(request), reply_markup=keyboards.main_menu())
        await cb.answer("Отменено")
        await ui.refresh_card(cb.bot, cfg, db, request_id)
        await ui.reply_to_manager(cb.bot, cfg, request, f"🚫 Клиент отменил заявку #{request['id']}")

    return router
