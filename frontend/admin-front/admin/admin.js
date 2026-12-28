// ===== Переключение вкладок =====
function switchTab(event, tabId) {
    document.querySelectorAll('.admin-tab').forEach(tab => tab.classList.remove('active'));
    document.querySelectorAll('.tab-content').forEach(content => content.classList.remove('active'));
    event.target.classList.add('active');
    document.getElementById(tabId).classList.add('active');

    if (tabId === 'bookings' && !bookingsLoaded) loadBookings();
    else if (tabId === 'bookings') bkAutoRefresh();
    if (tabId === 'schedule' && !scheduleLoaded) initSchedule();
    if (tabId === 'reviews' && !rvLoaded) rvLoad();
    if (tabId === 'news' && !nwLoaded) nwLoad();
}

// ===== Общие хелперы для работы с API =====
const API_BASE = '/api/v1';

async function apiFetch(path, options = {}) {
    const token = sessionStorage.getItem('adminToken');
    const headers = Object.assign(
        { 'Content-Type': 'application/json' },
        options.headers || {},
        token ? { 'Authorization': 'Bearer ' + token } : {}
    );

    const response = await fetch(API_BASE + path, Object.assign({}, options, { headers }));

    if (response.status === 401) {
        sessionStorage.clear();
        window.location.href = '/admin/';
        throw new Error('Сессия истекла');
    }

    const contentType = response.headers.get('content-type') || '';
    const isJson = contentType.includes('application/json');
    const data = isJson ? await response.json() : null;

    if (!response.ok) {
        const error = new Error((data && data.error) || 'Ошибка запроса');
        error.status = response.status;
        error.data = data;
        throw error;
    }

    return data;
}

function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str === undefined || str === null ? '' : str;
    return div.innerHTML;
}

function formatDateTime(iso) {
    const d = new Date(iso);
    const datePart = d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Yekaterinburg' });
    const timePart = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Yekaterinburg' });
    return { datePart, timePart };
}

const STATUS_LABELS = {
    pending:   { text: 'Ожидает оплаты',   cls: 'status-pending' },
    confirmed: { text: 'Подтверждено',     cls: 'status-confirmed' },
    cancelled: { text: 'Отменено',         cls: 'status-cancelled' },
    completed: { text: 'Завершено',        cls: 'status-confirmed' },
    no_show:   { text: 'Клиент не пришёл', cls: 'status-cancelled' },
};

const PAYMENT_LABELS = {
    pending:           'оплата ожидается',
    paid:              'оплачено',
    failed:            'оплата не прошла',
    refunded:          'возврат оформлен',
    refund_processing: 'возврат оформляется',
};

// ===== ЗАПИСИ КЛИЕНТОВ =====
let bookingsLoaded = false;
let bookingsById = {};
let bookingActionBusy = false;

const BK_PAGE_SIZE = 50;
let bkPage = 0;
let bkTotal = 0;
let bkFiltersInited = false;
let bkSearchTimer = null;
let bkLoadSeq = 0;

function bkInitFilters() {
    if (bkFiltersInited) return;
    bkFiltersInited = true;
    // По умолчанию: с сегодняшнего дня по Екатеринбургу (ближайшие записи сверху)
    document.getElementById('bkFrom').value = schedTodayKey();
}

function bkFilterValues() {
    return {
        search: (document.getElementById('bkSearch').value || '').trim(),
        status: document.getElementById('bkStatus').value,
        from:   document.getElementById('bkFrom').value,
        to:     document.getElementById('bkTo').value,
    };
}

function bkHasFilters() {
    const f = bkFilterValues();
    return !!(f.search || f.status || f.to || (f.from && f.from !== schedTodayKey()));
}

async function loadBookings(opts = {}) {
    const silent = !!opts.silent;
    bkInitFilters();
    const tbody = document.getElementById('bookingsTableBody');
    const seq = ++bkLoadSeq;
    const f = bkFilterValues();

    if (f.from && f.to && f.to < f.from) {
        bkTotal = 0;
        tbody.innerHTML = '<tr><td colspan="6">Дата «по» не может быть раньше даты «с».</td></tr>';
        document.getElementById('bkPager').innerHTML = '';
        document.getElementById('bkSummary').textContent = '';
        return;
    }

    if (!silent) tbody.innerHTML = '<tr><td colspan="6">Загрузка…</td></tr>';
    const params = new URLSearchParams({ limit: BK_PAGE_SIZE, offset: bkPage * BK_PAGE_SIZE });
    if (f.search) params.set('search', f.search);
    if (f.status) params.set('status', f.status);
    if (f.from)   params.set('from', f.from);
    if (f.to)     params.set('to', f.to);

    try {
        const data = await apiFetch('/admin/appointments?' + params.toString());
        if (seq !== bkLoadSeq) return;
        bookingsLoaded = true;
        bkTotal = (data && data.total != null) ? data.total : 0;
        const items = (data && data.items) ? data.items : [];
        // Страница опустела (после удаления/отмены): переходим на последнюю непустую
        if (items.length === 0 && bkPage > 0 && bkTotal > 0) {
            bkPage = Math.max(0, Math.ceil(bkTotal / BK_PAGE_SIZE) - 1);
            return loadBookings(opts);
        }
        const json = JSON.stringify(items);
        // Тихое обновление перерисовывает таблицу, только если данные изменились
        if (!silent || opts.force || json !== bkLastJson) {
            renderBookings(items);
            bkLastJson = json;
        }
        bkRenderPager();
        bkMarkUpdated();
    } catch (err) {
        if (seq !== bkLoadSeq) return;
        if (silent) {
            if (opts.force) alert('Не удалось обновить список: ' + err.message);
            return; // тихое обновление не трогает таблицу при ошибке
        }
        tbody.innerHTML = `<tr><td colspan="6">Не удалось загрузить записи: ${escapeHtml(err.message)}</td></tr>`;
    }
}

function bkRenderPager() {
    const summary = document.getElementById('bkSummary');
    const pager   = document.getElementById('bkPager');
    if (bkTotal === 0) { summary.textContent = ''; pager.innerHTML = ''; return; }
    const pages = Math.ceil(bkTotal / BK_PAGE_SIZE);
    const first = bkPage * BK_PAGE_SIZE + 1;
    const last  = Math.min(bkTotal, first + BK_PAGE_SIZE - 1);
    summary.textContent = `Найдено: ${bkTotal} ${schedPlural(bkTotal)}` +
        (pages > 1 ? ` · показаны ${first}–${last}` : '');
    if (pages <= 1) { pager.innerHTML = ''; return; }
    pager.innerHTML =
        `<button class="btn btn-small" onclick="bkGoPage(${bkPage - 1})" ${bkPage === 0 ? 'disabled' : ''}>← Назад</button>` +
        `<span class="bk-page-info">Страница ${bkPage + 1} из ${pages}</span>` +
        `<button class="btn btn-small" onclick="bkGoPage(${bkPage + 1})" ${bkPage >= pages - 1 ? 'disabled' : ''}>Вперёд →</button>`;
}

function bkGoPage(n) {
    const pages = Math.ceil(bkTotal / BK_PAGE_SIZE);
    if (n < 0 || n >= pages) return;
    bkPage = n;
    loadBookings();
    document.getElementById('bookings').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function bkApplyFilters() {
    clearTimeout(bkSearchTimer);
    bkSearchTimer = null;
    bkPage = 0;
    loadBookings();
}

function bkOnSearchInput() {
    clearTimeout(bkSearchTimer);
    bkSearchTimer = setTimeout(bkApplyFilters, 400);
}

function bkResetFilters() {
    document.getElementById('bkSearch').value  = '';
    document.getElementById('bkStatus').value  = '';
    document.getElementById('bkFrom').value    = schedTodayKey();
    document.getElementById('bkTo').value      = '';
    bkApplyFilters();
}

function renderBookings(list) {
    const tbody = document.getElementById('bookingsTableBody');
    bookingsById = {};
    list.forEach(a => { bookingsById[a.id] = a; });

    if (list.length === 0) {
        tbody.innerHTML = `<tr><td colspan="6">${bkHasFilters() ? 'По выбранным условиям записей нет.' : 'Пока нет ни одной записи.'}</td></tr>`;
        return;
    }

    tbody.innerHTML = list.map(appt => {
        const client = appt.client || {};
        const service = appt.service || {};
        const { datePart, timePart } = formatDateTime(appt.starts_at);
        const statusInfo = STATUS_LABELS[appt.status] || { text: appt.status, cls: 'status-pending' };
        const isRefundProcessing = (appt.refund_status === 'pending' || appt.refund_status === 'manual_pending') && appt.payment_status !== 'refunded';
        const paymentLabelBase = isRefundProcessing
            ? PAYMENT_LABELS['refund_processing']
            : (PAYMENT_LABELS[appt.payment_status] || appt.payment_status);
        const paymentLabel = paymentLabelBase + paymentSuffix(appt);

        return `
            <tr data-id="${appt.id}">
                <td>
                    <strong>${escapeHtml(client.first_name)} ${escapeHtml(client.last_name)}</strong><br>
                    <span style="font-size: 12px; color: var(--text-muted);">${escapeHtml(client.phone)} · ${escapeHtml(client.email)}</span>
                </td>
                <td>${escapeHtml(service.title)}</td>
                <td>${datePart}<br>${timePart}</td>
                <td>${appt.format === 'online' ? 'Онлайн' : 'Очно'}</td>
                <td>
                    <span class="status ${isRefundProcessing ? 'status-refund' : statusInfo.cls}">${isRefundProcessing ? (appt.refund_status === 'manual_pending' ? '⏳ Ожидает возврата в ЮKassa' : '⏳ Возврат оформляется') : statusInfo.text}</span><br>
                    <span style="font-size: 11px; color: var(--text-muted);">${escapeHtml(paymentLabel)}</span>
                </td>
                <td>
                    ${bookingActionsHtml(appt)}
                </td>
            </tr>
        `;
    }).join('');

    // Клик по строке (не по кнопке и не по ссылке) открывает карточку записи
    tbody.onclick = e => {
        if (e.target.closest('button, a, input, select')) return;
        const tr = e.target.closest('tr[data-id]');
        if (tr) openBookingDetails(tr.dataset.id);
    };
}

async function cancelBooking(id) {
    if (bookingActionBusy) return;
    const appt = bookingsById[id];
    if (!appt) { loadBookings(); return; }

    const isPaid = appt.payment_status === 'paid';
    let refund = false;

    if (isPaid && appt.payment_id) {
        const choice = await askRefundChoice(appt);
        if (!choice) return;
        if (choice === 'manual_refund') {
            // Открываем ЮKassa, одновременно отменяем запись с пометкой manual_pending
            window.open('https://yookassa.ru/my/payments', '_blank', 'noopener');
            bookingActionBusy = true;
            try {
                await apiFetch(`/admin/appointments/${id}/cancel`, {
                    method: 'POST',
                    body: JSON.stringify({ refund: false, manual_refund: true }),
                });
            } catch (err) {
                alert('Не удалось отменить запись: ' + err.message);
            } finally {
                bookingActionBusy = false;
                loadBookings();
            }
            return;
        }
        refund = false; // keep — отмена без возврата
    } else if (isPaid) {
        if (!confirm('Эта запись оплачена вручную (не через ЮKassa), поэтому вернуть деньги автоматически нельзя.\n\nОтменить запись? Деньги придётся вернуть клиенту самостоятельно.')) return;
    } else {
        if (!confirm('Отменить эту запись? Клиент не будет уведомлён автоматически.')) return;
    }

    bookingActionBusy = true;
    try {
        const res = await apiFetch(`/admin/appointments/${id}/cancel`, {
            method: 'POST',
            body: JSON.stringify({ refund }),
        });
        if (res && res.refunded) {
            // авто-возврат (refund=true) сейчас не используется, оставлено для совместимости
        }
    } catch (err) {
        alert('Не удалось отменить запись: ' + err.message);
    } finally {
        bookingActionBusy = false;
        loadBookings();
    }
}

async function deleteBooking(id) {
    if (!confirm('Удалить запись безвозвратно? Это действие нельзя отменить.')) return;
    try {
        await apiFetch(`/admin/appointments/${id}`, { method: 'DELETE' });
        loadBookings();
    } catch (err) {
        alert('Не удалось удалить запись: ' + err.message);
    }
}

// ===== Карточка записи =====
let bkDtOverlay = null;
let bkDtKeyHandler = null;

const PAYMENT_MODE_LABELS = { full: 'полная оплата', prepay_50: 'предоплата 50%' };
const REFUND_STATUS_LABELS = {
    pending: 'возврат оформляется в ЮKassa',
    manual_pending: 'ожидает ручного возврата в ЮKassa',
    succeeded: 'возврат выполнен',
};

function bkDtRow(label, valueHtml) {
    if (valueHtml === '' || valueHtml == null) return '';
    return `<div class="bk-dt-row"><div class="bk-dt-label">${label}</div><div class="bk-dt-value">${valueHtml}</div></div>`;
}

async function openBookingDetails(id) {
    if (bkDtOverlay) bkDetailsClose();
    const overlay = document.createElement('div');
    overlay.className = 'bk-modal';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:flex-start;justify-content:center;z-index:10000;padding:24px 16px;overflow-y:auto;';
    const card = document.createElement('div');
    card.className = 'bk-dt-card';
    card.innerHTML = '<div class="bk-rs-hint">Загрузка…</div>';
    overlay.appendChild(card);
    overlay.addEventListener('click', e => { if (e.target === overlay) bkDetailsClose(); });
    bkDtKeyHandler = e => { if (e.key === 'Escape') bkDetailsClose(); };
    document.addEventListener('keydown', bkDtKeyHandler);
    bkDtOverlay = overlay;
    document.body.appendChild(overlay);

    let data;
    try {
        data = await apiFetch(`/admin/appointments/${encodeURIComponent(id)}/details`);
    } catch (err) {
        if (bkDtOverlay !== overlay) return;
        card.innerHTML = `<div class="bk-rs-error">Не удалось загрузить запись: ${escapeHtml(err.message)}</div>
            <div class="bk-rs-actions"><button type="button" class="btn" onclick="bkDetailsClose()">Закрыть</button></div>`;
        return;
    }
    if (bkDtOverlay !== overlay) return; // окно закрыли во время загрузки
    card.innerHTML = bkDetailsHtml(data);
    bkLoadHistory(id, overlay);
    // Кнопки действий: выполняем действие и закрываем карточку
    const actions = card.querySelector('.bk-dt-actions-list');
    if (actions) actions.addEventListener('click', e => { if (e.target.closest('button')) bkDetailsClose(); });
}

function bkDetailsHtml(data) {
    const appt = data.appointment || {};
    const client = appt.client || {};
    const service = appt.service || {};
    const { datePart, timePart } = formatDateTime(appt.starts_at);
    const end = formatDateTime(appt.ends_at).timePart;
    const durationMin = Math.round((new Date(appt.ends_at) - new Date(appt.starts_at)) / 60000);
    const statusInfo = STATUS_LABELS[appt.status] || { text: appt.status, cls: 'status-pending' };
    const fullName = [client.last_name, client.first_name, client.patronym].filter(Boolean).join(' ');

    const contacts = [
        client.phone ? `<a href="tel:${escapeHtml(client.phone)}">${escapeHtml(client.phone)}</a>` : '',
        client.email ? `<a href="mailto:${escapeHtml(client.email)}">${escapeHtml(client.email)}</a>` : '',
    ].filter(Boolean).join('<br>');

    let payment = escapeHtml(PAYMENT_LABELS[appt.payment_status] || appt.payment_status || '');
    if (appt.amount_kopeks > 0) payment += ' · ' + escapeHtml(formatRubles(appt.amount_kopeks));
    if (appt.payment_mode === 'prepay_50' && appt.payment_status === 'paid' && appt.amount_kopeks > 0) {
        payment += ' · остаток при визите ' + escapeHtml(formatRubles(appt.amount_kopeks));
    }

    let cancelHtml = '<span class="bk-dt-muted">нет действующей ссылки</span>';
    if (data.cancel_url) {
        const exp = data.cancel_expires_at ? formatDateTime(data.cancel_expires_at) : null;
        cancelHtml = `<div class="bk-dt-link">
                <input type="text" class="form-input" id="bkDtCancelUrl" readonly value="${escapeHtml(data.cancel_url)}">
                <button type="button" class="btn btn-small" onclick="bkDtCopyCancel()">Копировать</button>
            </div>
            ${exp ? `<div class="bk-dt-muted">действует до ${exp.datePart}, ${exp.timePart}</div>` : ''}`;
    }

    const created = appt.created_at ? formatDateTime(appt.created_at) : null;

    return `
        <div class="bk-rs-title">Запись</div>
        <div class="bk-dt-grid">
            ${bkDtRow('Клиент', `<strong>${escapeHtml(fullName)}</strong>`)}
            ${bkDtRow('Контакты', contacts)}
            ${bkDtRow('Услуга', escapeHtml(service.title || ''))}
            ${bkDtRow('Дата и время', `${datePart}, ${timePart}–${end} <span class="bk-dt-muted">(${durationMin} мин, по Екатеринбургу)</span>`)}
            ${bkDtRow('Формат', appt.format === 'online' ? 'Онлайн' : 'Очно')}
            ${bkDtRow('Статус', `<span class="status ${statusInfo.cls}">${escapeHtml(statusInfo.text)}</span>`)}
            ${bkDtRow('Режим оплаты', escapeHtml(PAYMENT_MODE_LABELS[appt.payment_mode] || appt.payment_mode || ''))}
            ${bkDtRow('Оплата', payment)}
            ${bkDtRow('ID платежа', appt.payment_id ? `<code>${escapeHtml(appt.payment_id)}</code>` : '')}
            ${bkDtRow('Возврат', appt.refund_status ? escapeHtml(REFUND_STATUS_LABELS[appt.refund_status] || appt.refund_status) + (appt.refund_id ? ` <code>${escapeHtml(appt.refund_id)}</code>` : '') : '')}
            ${bkDtRow('Заметки', appt.notes ? `<div class="bk-dt-notes">${escapeHtml(appt.notes)}</div>` : '<span class="bk-dt-muted">нет</span>')}
            ${bkDtRow('Ссылка отмены', cancelHtml)}
            ${bkDtRow('Создана', created ? `${created.datePart}, ${created.timePart}` : '')}
        </div>
        <div class="bk-dt-history" id="bkDtHistory" hidden></div>
        <div class="bk-dt-actions">
            <div class="bk-dt-actions-list">${bookingActionsHtml(appt)}</div>
            <button type="button" class="btn" onclick="bkDetailsClose()">Закрыть</button>
        </div>
    `;
}

// ===== История действий по записи (журнал admin_actions) =====
const BK_ACTION_LABELS = {
    'appointment.create': 'Запись создана вручную',
    'appointment.status': 'Изменён статус',
    'appointment.reschedule': 'Перенос',
    'appointment.cancel': 'Отмена',
    'appointment.mark_paid': 'Отмечена оплата',
    'appointment.delete': 'Запись удалена',
};

function bkHistoryDetails(item) {
    const d = item.details || {};
    const st = s => escapeHtml((STATUS_LABELS[s] && STATUS_LABELS[s].text) || s || '');
    const dt = iso => { if (!iso) return '—'; const f = formatDateTime(iso); return `${f.datePart}, ${f.timePart}`; };
    switch (item.action) {
        case 'appointment.status':
            return `${st(d.from)} → ${st(d.to)}`;
        case 'appointment.reschedule':
            return `${dt(d.from)} → ${dt(d.to)}`;
        case 'appointment.cancel':
            if (d.manual_refund) return 'с возвратом через кабинет ЮKassa';
            if (d.refund) return 'с возвратом' + (d.refund_status ? ` (${escapeHtml(REFUND_STATUS_LABELS[d.refund_status] || d.refund_status)})` : '');
            return 'без возврата';
        case 'appointment.create':
            return d.payment_status ? escapeHtml(PAYMENT_LABELS[d.payment_status] || d.payment_status) : '';
        default:
            return '';
    }
}

async function bkLoadHistory(id, overlay) {
    let data;
    try {
        data = await apiFetch(`/admin/actions?entity=appointment&entity_id=${encodeURIComponent(id)}&limit=50`);
    } catch (err) {
        return; // журнал недоступен: карточка работает без истории
    }
    if (bkDtOverlay !== overlay) return;
    const box = document.getElementById('bkDtHistory');
    if (!box) return;
    const items = (data && data.items) || [];
    const rows = items.map(item => {
        const when = formatDateTime(item.created_at);
        const label = escapeHtml(BK_ACTION_LABELS[item.action] || item.action);
        const det = bkHistoryDetails(item);
        const who = item.admin_username ? ` <span class="bk-dt-muted">· ${escapeHtml(item.admin_username)}</span>` : '';
        return `<li><span class="bk-dt-muted">${when.datePart}, ${when.timePart}</span> ${label}${det ? ': ' + det : ''}${who}</li>`;
    }).join('');
    box.innerHTML = `<div class="bk-dt-history-title">История</div>` +
        (rows ? `<ul class="bk-dt-history-list">${rows}</ul>` : '<div class="bk-dt-muted">действий из админки пока не было</div>');
    box.hidden = false;
}

async function bkDtCopyCancel() {
    const input = document.getElementById('bkDtCancelUrl');
    if (!input) return;
    try {
        await navigator.clipboard.writeText(input.value);
    } catch (e) {
        input.select();
        document.execCommand('copy');
    }
    const btn = input.nextElementSibling;
    if (btn) { btn.textContent = 'Скопировано'; setTimeout(() => { btn.textContent = 'Копировать'; }, 1500); }
}

function bkDetailsClose() {
    if (bkDtKeyHandler) document.removeEventListener('keydown', bkDtKeyHandler);
    bkDtKeyHandler = null;
    if (bkDtOverlay) bkDtOverlay.remove();
    bkDtOverlay = null;
}

// ===== Перенос записи: окно со свободными слотами =====
const BK_SLOTS = ['10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00'];
let bkAvailCache = {};
let bkRescheduleAppt = null;
let bkRescheduleSelected = null;
let bkRsKeyHandler = null;
let bkRsOverlay = null;

// Дата и время в часовом поясе кабинета (Asia/Yekaterinburg), а не браузера и не UTC
function bkYektParts(iso) {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Yekaterinburg', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(iso));
    const g = t => parts.find(x => x.type === t).value;
    return { date: `${g('year')}-${g('month')}-${g('day')}`, time: `${g('hour')}:${g('minute')}` };
}

async function rescheduleBooking(id) {
    const appt = bookingsById[id];
    if (!appt) { loadBookings(); return; }
    bkRescheduleAppt = appt;
    bkRescheduleSelected = null;
    bkAvailCache = {}; // свежая занятость при каждом открытии окна
    openRescheduleModal();
}

function openRescheduleModal() {
    const appt = bkRescheduleAppt;
    if (!appt) return;
    const { datePart, timePart } = formatDateTime(appt.starts_at);
    const client = appt.client || {};
    const service = appt.service || {};

    const overlay = document.createElement('div');
    overlay.className = 'bk-modal';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:flex-start;justify-content:center;z-index:10000;padding:24px 16px;overflow-y:auto;';

    const card = document.createElement('div');
    card.className = 'bk-reschedule-card';
    card.style.cssText = 'background:#fff;border-radius:12px;max-width:480px;width:100%;padding:24px;box-shadow:0 10px 40px rgba(0,0,0,.25);';

    card.innerHTML = `
        <div class="bk-rs-title">Перенос записи</div>
        <div class="bk-rs-info">
            <strong>${escapeHtml(client.first_name)} ${escapeHtml(client.last_name)}</strong><br>
            ${escapeHtml(service.title)}<br>
            Текущее время: ${datePart}, ${timePart}
        </div>
        <div class="form-group">
            <label class="form-label">Новая дата</label>
            <input type="date" id="bkRsDate" class="form-input" min="${schedTodayKey()}">
        </div>
        <div class="bk-rs-slots-label">Свободное время <span class="bk-rs-tz">(по Екатеринбургу)</span></div>
        <div class="bk-rs-slots" id="bkRsSlots"><div class="bk-rs-hint">Выберите дату</div></div>
        <div class="bk-rs-actions">
            <button type="button" class="btn" id="bkRsConfirm" onclick="bkRescheduleConfirm()" disabled>Перенести</button>
            <button type="button" class="btn btn-danger" onclick="bkRescheduleClose()">Отмена</button>
        </div>
        <div class="bk-rs-error" id="bkRsError"></div>
    `;

    bkRsKeyHandler = e => { if (e.key === 'Escape') bkRescheduleClose(); };
    overlay.addEventListener('click', e => { if (e.target === overlay) bkRescheduleClose(); });
    document.addEventListener('keydown', bkRsKeyHandler);
    bkRsOverlay = overlay;

    overlay.appendChild(card);
    document.body.appendChild(overlay);

    const dateInput = document.getElementById('bkRsDate');
    // По умолчанию: день текущей записи, если он ещё не прошёл, иначе сегодня
    const curDay = bkYektParts(appt.starts_at).date;
    const today = schedTodayKey();
    dateInput.value = curDay > today ? curDay : today;
    dateInput.addEventListener('change', () => bkLoadSlotsForDate(dateInput.value));

    bkLoadSlotsForDate(dateInput.value);
    dateInput.focus();
}

function bkRescheduleClose() {
    if (bkRsKeyHandler) document.removeEventListener('keydown', bkRsKeyHandler);
    bkRsKeyHandler = null;
    if (bkRsOverlay) bkRsOverlay.remove();
    bkRsOverlay = null;
    bkRescheduleAppt = null;
    bkRescheduleSelected = null;
}

async function bkLoadSlotsForDate(dateStr) {
    const slotsEl = document.getElementById('bkRsSlots');
    if (!slotsEl) return;
    slotsEl.innerHTML = '<div class="bk-rs-hint">Загрузка…</div>';
    bkRescheduleSelected = null;
    document.getElementById('bkRsConfirm').disabled = true;

    const month = dateStr.slice(0, 7);
    let busy = bkAvailCache[month];
    if (!busy) {
        try {
            const resp = await fetch('/api/v1/availability?month=' + month);
            busy = await resp.json() || {};
            bkAvailCache[month] = busy;
        } catch (err) {
            slotsEl.innerHTML = '<div class="bk-rs-hint">Не удалось загрузить расписание</div>';
            return;
        }
    }

    const appt = bkRescheduleAppt;
    if (!appt || !document.getElementById('bkRsSlots')) return; // окно уже закрыто
    const durationMin = Math.round((new Date(appt.ends_at) - new Date(appt.starts_at)) / 60000);
    const cur = bkYektParts(appt.starts_at);
    const curDate = cur.date;
    const curTime = cur.time;
    const busySet = new Set(busy[dateStr] || []);
    // Часы самой переносимой записи не считаем занятыми
    if (dateStr === curDate) {
        const startH = parseInt(curTime.slice(0, 2), 10);
        for (let hh = startH; hh * 60 < startH * 60 + durationMin; hh++) {
            busySet.delete(String(hh).padStart(2, '0') + ':00');
        }
    }

    const now = new Date();
    const yektParts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Yekaterinburg', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(now);
    const gp = t => (gp2 => gp2 ? gp2.value : '')(yektParts.find(p => p.type === t));
    const nowYekt = `${gp('year')}-${gp('month')}-${gp('day')}`;
    const nowHour = parseInt(gp('hour'), 10);

    const available = [];
    for (const slot of BK_SLOTS) {
        const h = parseInt(slot.slice(0, 2), 10);
        const endMin = h * 60 + durationMin;
        if (endMin > 20 * 60) continue; // сеанс выходит за 20:00

        // Проверяем все часы, которые покроет сеанс
        let free = true;
        for (let hh = h; hh * 60 < endMin; hh++) {
            const key = String(hh).padStart(2, '0') + ':00';
            if (busySet.has(key)) { free = false; break; }
        }

        // Не показываем прошедшие часы сегодня
        if (dateStr === nowYekt && h <= nowHour) free = false;

        const isCurrent = (dateStr === curDate && slot === curTime);
        available.push({ slot, free, isCurrent });
    }

    if (available.length === 0) {
        slotsEl.innerHTML = '<div class="bk-rs-hint">На эту дату нет свободных слотов</div>';
        return;
    }

    slotsEl.innerHTML = available.map(s => {
        if (s.isCurrent) return `<button type="button" class="bk-slot bk-slot-current" disabled>${s.slot} (текущее)</button>`;
        if (!s.free) return `<button type="button" class="bk-slot bk-slot-busy" disabled>${s.slot}</button>`;
        return `<button type="button" class="bk-slot" onclick="bkSelectSlot(this, '${s.slot}')">${s.slot}</button>`;
    }).join('');
}

function bkSelectSlot(btn, slot) {
    bkRescheduleSelected = slot;
    document.querySelectorAll('.bk-slot.bk-slot-selected').forEach(b => b.classList.remove('bk-slot-selected'));
    btn.classList.add('bk-slot-selected');
    document.getElementById('bkRsConfirm').disabled = false;
}

async function bkRescheduleConfirm() {
    if (!bkRescheduleSelected || !bkRescheduleAppt) return;
    const dateStr = document.getElementById('bkRsDate').value;
    if (!dateStr) return;
    const [y, mo, d] = dateStr.split('-').map(Number);
    const [hh, mi] = bkRescheduleSelected.split(':').map(Number);
    const startsAt = toCalendarISO(y, mo, d, hh, mi);

    const errEl = document.getElementById('bkRsError');
    errEl.textContent = '';
    const btn = document.getElementById('bkRsConfirm');
    btn.disabled = true;
    btn.textContent = 'Перенос…';

    try {
        await apiFetch(`/admin/appointments/${bkRescheduleAppt.id}/reschedule`, {
            method: 'PATCH',
            body: JSON.stringify({ starts_at: startsAt }),
        });
        bkRescheduleClose();
        loadBookings();
    } catch (err) {
        errEl.textContent = 'Не удалось перенести: ' + err.message;
        btn.disabled = false;
        btn.textContent = 'Перенести';
    }
}


// ===== Ручное создание записи (клиент договорился по телефону и т.п.) =====
let servicesForSelect = [];

async function ensureServiceOptionsLoaded() {
    if (servicesForSelect.length > 0) return;
    try {
        const response = await fetch('/api/v1/services');
        servicesForSelect = await response.json() || [];
        const select = document.getElementById('manualServiceSelect');
        select.innerHTML = servicesForSelect
            .map(s => `<option value="${s.id}">${escapeHtml(s.title)} — ${(s.price_kopeks / 100).toLocaleString('ru-RU')} ₽</option>`)
            .join('');
    } catch (err) {
        console.error('Не удалось загрузить список услуг:', err);
    }
}

// Минимальная дата в форме ручной записи: сегодня по Екатеринбургу
function setManualDateMin() {
    const input = document.getElementById('manualDate');
    if (input) input.min = schedTodayKey();
}

async function toggleManualBookingForm() {
    const form = document.getElementById('manualBookingForm');
    const isHidden = form.style.display === 'none' || !form.style.display;
    form.style.display = isHidden ? 'block' : 'none';
    if (isHidden) {
        await ensureServiceOptionsLoaded();
        document.getElementById('manualFirstName').focus();
    } else {
        clearManualBookingForm();
    }
}

function clearManualBookingForm() {
    ['manualFirstName', 'manualLastName', 'manualPatronym', 'manualPhone', 'manualEmail', 'manualDate', 'manualTime', 'manualNotes']
        .forEach(id => { document.getElementById(id).value = ''; });
}

// Показать/скрыть сообщение об ошибке в форме ручной записи
function manualFormError(msg) {
    let el = document.getElementById('manualFormError');
    if (!el) {
        el = document.createElement('div');
        el.id = 'manualFormError';
        el.className = 'bk-form-error';
        const actions = document.querySelector('#manualBookingForm .card-actions');
        if (actions) actions.insertAdjacentElement('beforebegin', el);
    }
    el.textContent = msg || '';
    el.style.display = msg ? 'block' : 'none';
}

async function saveManualBooking() {
    manualFormError('');
    const firstName = document.getElementById('manualFirstName').value.trim();
    const lastName  = document.getElementById('manualLastName').value.trim();
    const patronym  = document.getElementById('manualPatronym').value.trim();
    const phone     = document.getElementById('manualPhone').value.trim();
    const email     = document.getElementById('manualEmail').value.trim();
    const serviceId = document.getElementById('manualServiceSelect').value;
    const dateStr   = document.getElementById('manualDate').value;
    const timeStr   = document.getElementById('manualTime').value;
    const format    = document.getElementById('manualFormat').value;
    const paymentStatus = document.getElementById('manualPaymentStatus').value;
    const notes     = document.getElementById('manualNotes').value.trim();

    // Клиентская валидация
    const errors = [];
    if (!firstName) errors.push('имя');
    if (!lastName)  errors.push('фамилия');
    if (!phone)     errors.push('телефон');
    if (!email) {
        errors.push('email');
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        manualFormError('Некорректный email: введите адрес в формате name@example.com');
        return;
    }
    if (!serviceId) errors.push('услуга');
    if (!dateStr)   errors.push('дата');
    if (!timeStr) {
        errors.push('время');
    } else {
        const [hh, mi] = timeStr.split(':').map(Number);
        if (mi !== 0) {
            manualFormError('Время должно быть ровно на целый час (например, 11:00)');
            return;
        }
        if (hh < 10 || hh >= 20) {
            manualFormError('Время приёма — с 10:00 до 19:00 по Екатеринбургу');
            return;
        }
        // Проверка: выбранный слот ещё не прошёл (по Екатеринбургу)
        if (dateStr) {
            const [y, mo, d] = dateStr.split('-').map(Number);
            const slotMs = new Date(toCalendarISO(y, mo, d, hh, mi)).getTime();
            if (slotMs <= Date.now()) {
                manualFormError('Нельзя записать на прошедшее время');
                return;
            }
        }
    }
    if (errors.length > 0) {
        manualFormError('Заполните обязательные поля: ' + errors.join(', '));
        return;
    }

    const [y, mo, d] = dateStr.split('-').map(Number);
    const [hh, mi] = timeStr.split(':').map(Number);
    const startsAt = toCalendarISO(y, mo, d, hh, mi);

    try {
        await apiFetch('/admin/appointments', {
            method: 'POST',
            body: JSON.stringify({
                client: { first_name: firstName, last_name: lastName, patronym, phone, email },
                service_id: serviceId,
                format,
                starts_at: startsAt,
                payment_status: paymentStatus,
                notes,
            }),
        });
        manualFormError('');
        clearManualBookingForm();
        toggleManualBookingForm();
        alert('Запись создана, клиенту отправлено письмо с подтверждением');
        loadBookings();
    } catch (err) {
        manualFormError('Не удалось создать запись: ' + err.message);
    }
}

// Время записи привязано к часовому поясу кабинета (Asia/Yekaterinburg, +05:00),
// а не к часовому поясу браузера. Бэкенд принимает только RFC3339 со смещением +05:00.
function toCalendarISO(year, month1, day, hh, mm) {
    const p = n => String(n).padStart(2, '0');
    return `${year}-${p(month1)}-${p(day)}T${p(hh)}:${p(mm)}:00+05:00`;
}


// ===== Действия над записями: кнопки, возврат, статусы =====
function formatRubles(kopeks) {
    return (kopeks / 100).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' ₽';
}

function paymentSuffix(appt) {
    if (appt.payment_mode === 'prepay_50' && appt.amount_kopeks > 0) {
        const prepay   = appt.amount_kopeks;
        const fullPrice = prepay * 2;
        const remainder = fullPrice - prepay;
        let s = ' · предоплата ' + formatRubles(prepay);
        if (appt.payment_status !== 'paid' && appt.payment_status !== 'refunded') {
            // оплата ещё не прошла — показываем только сумму предоплаты
        } else if (appt.payment_status === 'paid') {
            s += ' · остаток при визите ' + formatRubles(remainder);
        }
        return s;
    }
    return appt.amount_kopeks > 0 ? ' · ' + formatRubles(appt.amount_kopeks) : '';
}

function bookingBtn(label, handler, danger) {
    return `<button class="btn btn-small${danger ? ' btn-danger' : ''}" onclick="${handler}">${label}</button>`;
}

function bookingActionsHtml(appt) {
    const id = appt.id;
    const isActive = appt.status === 'pending' || appt.status === 'confirmed';
    const isPaid = appt.payment_status === 'paid';
    const started = new Date(appt.starts_at).getTime() <= Date.now();
    const parts = [];

    if (isActive) parts.push(bookingBtn('Перенести', `rescheduleBooking('${id}')`));
    if (appt.status === 'confirmed' && appt.payment_status === 'pending' && !appt.payment_id) {
        parts.push(bookingBtn('Отметить оплаченной', `markBookingPaid('${id}')`));
    }
    if (appt.status === 'confirmed' && started) {
        parts.push(bookingBtn('Завершено', `setBookingStatus('${id}', 'completed')`));
        parts.push(bookingBtn('Не пришёл', `setBookingStatus('${id}', 'no_show')`, true));
    }
    if (isActive) parts.push(bookingBtn('Отменить', `cancelBooking('${id}')`, true));
    // Оплаченную запись удалять нельзя: сначала отмена (с возвратом или без)
    if (!isPaid) parts.push(bookingBtn('Удалить', `deleteBooking('${id}')`, true));

    return parts.join(' ');
}

// Окно «Вернуть клиенту деньги?». Возвращает 'manual_refund', 'keep' или null (не отменять).
function askRefundChoice(appt) {
    return new Promise(resolve => {
        const client = appt.client || {};
        const service = appt.service || {};
        const { datePart, timePart } = formatDateTime(appt.starts_at);

        const overlay = document.createElement('div');
        overlay.className = 'bk-modal';
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;z-index:10000;padding:16px;';

        const card = document.createElement('div');
        card.style.cssText = 'background:#fff;border-radius:12px;max-width:440px;width:100%;padding:24px;box-shadow:0 10px 40px rgba(0,0,0,.25);';
        card.innerHTML = `
            <div style="font-size:20px;font-weight:600;margin-bottom:10px;">Вернуть клиенту деньги?</div>
            <div style="font-size:14px;line-height:1.6;margin-bottom:12px;">
                <strong>${escapeHtml(client.first_name)} ${escapeHtml(client.last_name)}</strong><br>
                ${escapeHtml(service.title)}<br>
                ${datePart}, ${timePart}
                ${appt.amount_kopeks > 0 ? `<br>Оплачено: ${formatRubles(appt.amount_kopeks)}` : ''}
            </div>
            <div style="font-size:13px;color:#666;line-height:1.5;margin-bottom:16px;">
                Выберите действие:
            </div>
            <div style="display:flex;flex-direction:column;gap:8px;">
                <button type="button" class="btn" data-choice="manual_refund">Перейти в ЮKassa для возврата</button>
                <button type="button" class="btn btn-danger" data-choice="keep">Отменить без возврата</button>
                <button type="button" class="btn" data-choice="back" style="background:#eee;color:#333;">Не отменять</button>
            </div>
        `;

        function close(choice) {
            document.removeEventListener('keydown', onKey);
            overlay.remove();
            resolve(choice);
        }
        function onKey(e) { if (e.key === 'Escape') close(null); }

        card.querySelectorAll('button').forEach(btn => {
            btn.addEventListener('click', () => close(btn.dataset.choice === 'back' ? null : btn.dataset.choice));
        });
        overlay.addEventListener('click', e => { if (e.target === overlay) close(null); });
        document.addEventListener('keydown', onKey);

        overlay.appendChild(card);
        document.body.appendChild(overlay);
    });
}

async function setBookingStatus(id, status) {
    if (bookingActionBusy) return;
    const question = status === 'completed'
        ? 'Отметить приём как состоявшийся? Изменить это потом будет нельзя.'
        : 'Отметить, что клиент не пришёл? Деньги по записи не возвращаются, изменить это потом будет нельзя.';
    if (!confirm(question)) return;

    bookingActionBusy = true;
    try {
        await apiFetch(`/admin/appointments/${id}/status`, {
            method: 'PATCH',
            body: JSON.stringify({ status }),
        });
    } catch (err) {
        alert('Не удалось изменить статус: ' + err.message);
    } finally {
        bookingActionBusy = false;
        loadBookings();
    }
}

async function markBookingPaid(id) {
    if (bookingActionBusy) return;
    if (!confirm('Отметить запись как оплаченную (наличные или перевод)?')) return;

    bookingActionBusy = true;
    try {
        await apiFetch(`/admin/appointments/${id}/mark-paid`, { method: 'POST' });
    } catch (err) {
        alert('Не удалось отметить оплату: ' + err.message);
    } finally {
        bookingActionBusy = false;
        loadBookings();
    }
}

// Кнопка «Выйти» в шапке (функция logout() объявлена в admin.html)
document.addEventListener('DOMContentLoaded', () => {
    const link = document.querySelector('.admin-logout');
    if (link) link.addEventListener('click', e => { e.preventDefault(); logout(); });
    loadServices();
});


// ===== РАСПИСАНИЕ =====
const SCHED_SLOTS = ['10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00'];
const SCHED_MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
const SCHED_MONTHS_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const SCHED_WEEKDAYS = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
const SCHED_DAY_NAMES = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];

let scheduleLoaded = false;
let schedBusy = false;
let schedYear = 0;
let schedMonth = 0;
let schedSelected = null;
let schedData = { slots: SCHED_SLOTS, blocks: [], appointments: [] };

function schedPad(n) { return String(n).padStart(2, '0'); }
function schedKey(y, m0, d) { return `${y}-${schedPad(m0 + 1)}-${schedPad(d)}`; }

function schedTodayKey() {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Yekaterinburg', year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date());
    const get = type => parts.find(p => p.type === type).value;
    return `${get('year')}-${get('month')}-${get('day')}`;
}

function schedPlural(n) {
    const m10 = n % 10, m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return 'запись';
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'записи';
    return 'записей';
}

function schedEntry(idx, key) {
    return idx[key] || { fullBlock: null, slotBlocks: {}, booked: {}, appts: [] };
}

function schedIndex() {
    const idx = {};
    const ensure = date => idx[date] || (idx[date] = { fullBlock: null, slotBlocks: {}, booked: {}, appts: [] });
    schedData.blocks.forEach(b => {
        const e = ensure(b.date);
        if (b.slot_time) e.slotBlocks[b.slot_time] = b; else e.fullBlock = b;
    });
    schedData.appointments.forEach(a => {
        const e = ensure(a.date);
        e.appts.push(a);
        (a.slots || []).forEach(t => { e.booked[t] = a; });
    });
    return idx;
}

function schedDayInfo(e, slots) {
    const blocked = new Set(e.fullBlock ? slots : Object.keys(e.slotBlocks));
    const busy = new Set([...blocked, ...Object.keys(e.booked)]);
    return {
        closed: !!e.fullBlock,
        blockedCount: blocked.size,
        full: busy.size >= slots.length,
        apptCount: e.appts.length,
    };
}

function initSchedule() {
    const [y, m] = schedTodayKey().split('-').map(Number);
    schedYear = y;
    schedMonth = m - 1;
    schedSelected = schedTodayKey();

    const hourFrom = document.getElementById('schedHourFrom');
    const hourTo = document.getElementById('schedHourTo');
    hourFrom.innerHTML = SCHED_SLOTS.map(t => `<option value="${t}">${t}</option>`).join('');
    hourTo.innerHTML = SCHED_SLOTS.map(t => {
        const end = schedPad(Number(t.slice(0, 2)) + 1) + ':00';
        return `<option value="${end}">${end}</option>`;
    }).join('');
    hourTo.value = '20:00';
    document.getElementById('schedFrom').min = schedTodayKey();
    document.getElementById('schedTo').min = schedTodayKey();

    loadSchedule();
}

async function loadSchedule() {
    const grid = document.getElementById('schedCalendar');
    try {
        const data = await apiFetch(`/admin/schedule?month=${schedYear}-${schedPad(schedMonth + 1)}`);
        schedData = {
            slots: (data.slots && data.slots.length) ? data.slots : SCHED_SLOTS,
            blocks: data.blocks || [],
            appointments: data.appointments || [],
        };
        scheduleLoaded = true;
        renderSchedule();
    } catch (err) {
        grid.innerHTML = `<div class="sch-error">Не удалось загрузить расписание: ${escapeHtml(err.message)}</div>`;
    }
}

function renderSchedule() {
    const slots = schedData.slots;
    const idx = schedIndex();
    const today = schedTodayKey();

    document.getElementById('schedMonthTitle').textContent = SCHED_MONTHS[schedMonth] + ' ' + schedYear;

    const offset = (new Date(schedYear, schedMonth, 1).getDay() + 6) % 7;
    const daysInMonth = new Date(schedYear, schedMonth + 1, 0).getDate();

    let html = SCHED_DAY_NAMES.map(n => `<div class="calendar-day-name">${n}</div>`).join('');
    for (let i = 0; i < offset; i++) html += '<div class="calendar-day empty"></div>';

    for (let d = 1; d <= daysInMonth; d++) {
        const key = schedKey(schedYear, schedMonth, d);
        const info = schedDayInfo(schedEntry(idx, key), slots);
        const cls = ['calendar-day', 'sch-day'];
        if (key < today) cls.push('sch-past');
        if (key === today) cls.push('sch-today');
        if (key === schedSelected) cls.push('selected');
        if (info.closed) cls.push('sch-closed');
        else if (info.full) cls.push('sch-full');
        else if (info.blockedCount > 0) cls.push('sch-partial');
        if (info.apptCount > 0) cls.push('sch-has');

        const notes = [];
        if (info.closed) notes.push('закрыт');
        else if (info.blockedCount > 0) notes.push(`закрыто ${info.blockedCount} ч`);
        if (info.apptCount > 0) notes.push(`${info.apptCount} ${schedPlural(info.apptCount)}`);

        html += `<div class="${cls.join(' ')}" data-date="${key}" onclick="schedSelectDay('${key}')">` +
            `<span class="sch-num">${d}</span><span class="sch-sub">${notes.join('<br>')}</span></div>`;
    }
    document.getElementById('schedCalendar').innerHTML = html;
    renderScheduleDay(idx);
}

function renderScheduleDay(idx) {
    const panel = document.getElementById('schedDayPanel');
    if (!schedSelected) {
        panel.innerHTML = '<p class="sch-hint">Выберите день в календаре, чтобы закрыть или открыть часы приёма.</p>';
        return;
    }
    const slots = schedData.slots;
    const e = schedEntry(idx || schedIndex(), schedSelected);
    const info = schedDayInfo(e, slots);
    const past = schedSelected < schedTodayKey();
    const [y, m, d] = schedSelected.split('-').map(Number);
    const title = `${d} ${SCHED_MONTHS_GEN[m - 1]}, ${SCHED_WEEKDAYS[new Date(y, m - 1, d).getDay()]}`;

    const cells = slots.map(t => {
        const booked = e.booked[t];
        const block = e.fullBlock || e.slotBlocks[t];
        const cls = ['sch-slot'];
        const notes = [];
        if (booked) {
            cls.push('booked');
            notes.push(escapeHtml(booked.client_name) + (booked.status === 'pending' ? ' (ждёт оплаты)' : ''));
        }
        if (block) {
            cls.push('blocked');
            notes.push('закрыто' + (block.reason ? ' · ' + escapeHtml(block.reason) : ''));
        }
        if (!booked && !block) { cls.push('free'); notes.push('свободно'); }
        return `<div class="${cls.join(' ')}" onclick="schedToggleSlot('${schedSelected}', '${t}')">` +
            `<span class="sch-slot-time">${t}</span><span class="sch-slot-note">${notes.join('<br>')}</span></div>`;
    }).join('');

    const hasBlocks = info.closed || info.blockedCount > 0;
    const controls = past
        ? '<p class="sch-hint">Это прошедший день, расписание менять нельзя.</p>'
        : `<p class="sch-hint">Нажмите на час, чтобы закрыть или открыть его. Занятые записью часы закрыть нельзя.</p>
           <div class="sch-form-row">
               <input type="text" id="schedReason" class="sch-input sch-wide" maxlength="200" placeholder="Причина закрытия (необязательно)">
               ${info.closed ? '' : '<button class="btn btn-small" onclick="schedCloseDay()">Закрыть весь день</button>'}
               ${hasBlocks ? '<button class="btn btn-small btn-danger" onclick="schedOpenDay()">Открыть весь день</button>' : ''}
           </div>`;

    panel.innerHTML = `<h3 class="sch-h3">${title}</h3><div class="sch-slots">${cells}</div>${controls}`;
}

function schedSelectDay(key) {
    schedSelected = key;
    renderSchedule();
}

async function schedChangeMonth(delta) {
    const next = new Date(schedYear, schedMonth + delta, 1);
    schedYear = next.getFullYear();
    schedMonth = next.getMonth();
    schedSelected = null;
    await loadSchedule();
}

function schedReasonValue() {
    const input = document.getElementById('schedReason');
    return input ? input.value.trim() : '';
}

// Создание закрытий. Если на это время уже есть записи, бэкенд вернёт список, и мы спросим, закрывать ли всё равно.
async function schedPostBlocks(payload) {
    try {
        return await apiFetch('/admin/blocks', { method: 'POST', body: JSON.stringify(payload) });
    } catch (err) {
        if (err.status === 409 && err.data && err.data.need_force) {
            const lines = (err.data.conflicts || []).map(c => `• ${c.when}: ${c.client}`).join('\n');
            if (!confirm(`${err.data.error}\n\n${lines}\n\nЗакрытие не отменяет эти записи, клиенты придут по записи. Закрыть всё равно?`)) return null;
            return await apiFetch('/admin/blocks', {
                method: 'POST',
                body: JSON.stringify(Object.assign({}, payload, { force: true })),
            });
        }
        throw err;
    }
}

async function schedRun(action, errorText) {
    if (schedBusy) return;
    schedBusy = true;
    try {
        await action();
    } catch (err) {
        alert(errorText + ': ' + err.message);
    } finally {
        schedBusy = false;
        await loadSchedule();
    }
}

function schedToggleSlot(date, time) {
    if (schedBusy) return;
    if (date < schedTodayKey()) { alert('Это прошедший день, расписание менять нельзя.'); return; }

    const e = schedEntry(schedIndex(), date);
    if (e.fullBlock) {
        alert('Весь день закрыт. Чтобы открыть отдельные часы, сначала нажмите «Открыть весь день».');
        return;
    }
    const block = e.slotBlocks[time];
    if (!block && e.booked[time]) {
        alert('Этот час занят записью. Чтобы освободить его, отмените или перенесите запись на вкладке «Записи клиентов».');
        return;
    }
    return schedRun(async () => {
        if (block) {
            await apiFetch('/admin/blocks/' + block.id, { method: 'DELETE' });
        } else {
            await schedPostBlocks({ date, slot_times: [time], reason: schedReasonValue() });
        }
    }, 'Не удалось изменить расписание');
}

function schedCloseDay() {
    if (!schedSelected) return;
    const date = schedSelected;
    return schedRun(() => schedPostBlocks({ date, reason: schedReasonValue() }), 'Не удалось закрыть день');
}

function schedOpenDay() {
    if (!schedSelected) return;
    const date = schedSelected;
    return schedRun(
        () => apiFetch(`/admin/blocks?from=${date}&to=${date}`, { method: 'DELETE' }),
        'Не удалось открыть день'
    );
}

function schedReadPeriod() {
    const from = document.getElementById('schedFrom').value;
    const to = document.getElementById('schedTo').value || from;
    if (!from) { alert('Укажите дату «с».'); return null; }
    if (to < from) { alert('Дата «по» раньше даты «с».'); return null; }

    const weekdays = [...document.querySelectorAll('.sch-wd:checked')].map(el => Number(el.value));
    if (weekdays.length === 0) { alert('Выберите хотя бы один день недели.'); return null; }

    const payload = { from, to, reason: document.getElementById('schedPeriodReason').value.trim() };
    if (weekdays.length < 7) payload.weekdays = weekdays;

    const mode = document.querySelector('input[name="schedMode"]:checked').value;
    if (mode === 'hours') {
        const hourFrom = document.getElementById('schedHourFrom').value;
        const hourTo = document.getElementById('schedHourTo').value;
        const times = SCHED_SLOTS.filter(t => t >= hourFrom && t < hourTo);
        if (times.length === 0) { alert('Время «до» должно быть позже времени «с».'); return null; }
        if (times.length < SCHED_SLOTS.length) payload.slot_times = times;
    }
    return payload;
}

function schedClosePeriod() {
    const payload = schedReadPeriod();
    if (!payload) return;
    return schedRun(async () => {
        const res = await schedPostBlocks(payload);
        if (res) {
            alert(`Закрыто: ${res.created}` + (res.skipped ? `. Уже было закрыто: ${res.skipped}.` : '.'));
        }
    }, 'Не удалось закрыть период');
}

function schedOpenPeriod() {
    const from = document.getElementById('schedFrom').value;
    const to = document.getElementById('schedTo').value || from;
    if (!from) { alert('Укажите дату «с».'); return; }
    if (to < from) { alert('Дата «по» раньше даты «с».'); return; }
    if (!confirm(`Открыть всё, что закрыто с ${from} по ${to}? Записи клиентов это не затронет.`)) return;
    return schedRun(async () => {
        const res = await apiFetch(`/admin/blocks?from=${from}&to=${to}`, { method: 'DELETE' });
        alert(`Открыто закрытий: ${res.deleted}.`);
    }, 'Не удалось открыть период');
}

// ===== УСЛУГИ =====
const SVC_FORMAT_LABELS = { online: 'только онлайн', offline: 'только очно', both: 'онлайн и очно' };
let svcById = {};
let svcEditingId = null;
let svcBusy = false;

function svcFormatPrice(kopeks) {
    const rub = (kopeks || 0) / 100;
    if (rub === 0) return 'бесплатно';
    return rub.toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' ₽';
}

async function loadServices() {
    const box = document.getElementById('svcList');
    try {
        const list = await apiFetch('/admin/services');
        renderServices(list || []);
    } catch (err) {
        box.innerHTML = `<div class="empty-state">Не удалось загрузить услуги: ${escapeHtml(err.message)}</div>`;
    }
}

function renderServices(list) {
    const box = document.getElementById('svcList');
    svcById = {};
    list.forEach(s => { svcById[s.id] = s; });

    if (list.length === 0) {
        box.innerHTML = '<div class="empty-state">Услуг пока нет. Нажмите «Добавить новую услугу».</div>';
        return;
    }

    const sorted = list.slice().sort((a, b) =>
        (Number(b.is_active) - Number(a.is_active)) || String(a.title).localeCompare(String(b.title), 'ru'));

    box.innerHTML = sorted.map(s => {
        const onSite = s.is_active && !s.is_demo;
        const badges = [];
        if (onSite) badges.push('<span class="status status-confirmed">На сайте</span>');
        if (!s.is_active) badges.push('<span class="status status-cancelled">Скрыта</span>');
        if (s.is_demo) badges.push('<span class="status status-pending">Демо</span>');
        const id = escapeHtml(s.id);
        return `
            <div class="card${onSite ? '' : ' svc-card-muted'}">
                <div class="card-header">
                    <div>
                        <h3 class="card-title">${escapeHtml(s.title)}</h3>
                        <p class="card-meta">${escapeHtml(s.duration_min)} минут • ${svcFormatPrice(s.price_kopeks)} • ${escapeHtml(SVC_FORMAT_LABELS[s.format] || s.format)}</p>
                    </div>
                    <div class="svc-badges">${badges.join('')}</div>
                </div>
                ${s.description ? `<p class="card-description svc-desc">${escapeHtml(s.description)}</p>` : ''}
                <div class="card-actions">
                    <button class="btn btn-small" onclick="svcMove('${id}', 'up')" title="Выше">↑</button>
                    <button class="btn btn-small" onclick="svcMove('${id}', 'down')" title="Ниже">↓</button>
                    <button class="btn btn-small" onclick="svcOpenForm('${id}')">Редактировать</button>
                    <button class="btn btn-small" onclick="svcToggleActive('${id}')">${s.is_active ? 'Скрыть с сайта' : 'Показать на сайте'}</button>
                    <button class="btn btn-small btn-danger" onclick="svcDelete('${id}')">Удалить</button>
                </div>
            </div>`;
    }).join('');
}

function svcOpenForm(id) {
    const s = id ? svcById[id] : null;
    if (id && !s) return;
    svcEditingId = s ? s.id : null;
    document.getElementById('svcFormTitle').textContent = s ? 'Редактирование услуги' : 'Новая услуга';
    document.getElementById('svcTitle').value = s ? s.title : '';
    document.getElementById('svcDescription').value = s ? s.description : '';
    document.getElementById('svcPrice').value = s ? s.price_kopeks / 100 : '';
    document.getElementById('svcDuration').value = s ? s.duration_min : 60;
    document.getElementById('svcFormat').value = s ? s.format : 'both';
    document.getElementById('svcIsActive').checked = s ? s.is_active : true;
    document.getElementById('svcIsDemo').checked = s ? s.is_demo : false;
    const form = document.getElementById('svcForm');
    form.style.display = 'block';
    form.scrollIntoView({ behavior: 'smooth', block: 'start' });
    document.getElementById('svcTitle').focus();
}

function svcCloseForm() {
    svcEditingId = null;
    document.getElementById('svcForm').style.display = 'none';
}

async function svcSave() {
    if (svcBusy) return;
    const title = document.getElementById('svcTitle').value.trim();
    const description = document.getElementById('svcDescription').value.trim();
    const priceRaw = document.getElementById('svcPrice').value.trim().replace(',', '.');
    const durationRaw = document.getElementById('svcDuration').value.trim();
    const isActive = document.getElementById('svcIsActive').checked;
    const isDemo = document.getElementById('svcIsDemo').checked;

    if (!title) { alert('Укажите название услуги.'); return; }
    const price = Number(priceRaw);
    if (priceRaw === '' || !Number.isFinite(price) || price < 0) {
        alert('Укажите цену в рублях (0, если услуга бесплатная).');
        return;
    }
    const duration = Number(durationRaw);
    if (!Number.isInteger(duration) || duration < 15 || duration > 480) {
        alert('Длительность: целое число минут от 15 до 480.');
        return;
    }
    if (price === 0 && isActive && !isDemo &&
        !confirm('Цена 0 ₽: клиенты будут записываться бесплатно. Сохранить?')) return;

    const body = {
        title,
        description,
        price_kopeks: Math.round(price * 100),
        duration_min: duration,
        format: document.getElementById('svcFormat').value,
        is_active: isActive,
        is_demo: isDemo,
    };

    svcBusy = true;
    const btn = document.getElementById('svcSaveBtn');
    btn.disabled = true;
    try {
        if (svcEditingId) {
            await apiFetch(`/admin/services/${svcEditingId}`, { method: 'PATCH', body: JSON.stringify(body) });
        } else {
            await apiFetch('/admin/services', { method: 'POST', body: JSON.stringify(body) });
        }
        svcCloseForm();
        servicesForSelect = []; // список услуг в форме ручной записи перезагрузится
        await loadServices();
    } catch (err) {
        alert('Не удалось сохранить услугу: ' + err.message);
    } finally {
        svcBusy = false;
        btn.disabled = false;
    }
}

async function svcMove(id, direction) {
    if (svcBusy) return;
    svcBusy = true;
    try {
        await apiFetch(`/admin/services/${id}/move`, { method: 'POST', body: JSON.stringify({ direction }) });
        await loadServices();
    } catch (err) {
        if (err.status !== 409) alert('Не удалось изменить порядок: ' + err.message);
    } finally { svcBusy = false; }
}

async function svcToggleActive(id) {
    const s = svcById[id];
    if (!s || svcBusy) return;
    const next = !s.is_active;
    const question = next
        ? `Показать услугу «${s.title}» на сайте?`
        : `Скрыть услугу «${s.title}» с сайта?\n\nКлиенты больше не смогут на неё записаться. Существующие записи останутся.`;
    if (!confirm(question)) return;
    svcBusy = true;
    try {
        await apiFetch(`/admin/services/${id}`, { method: 'PATCH', body: JSON.stringify({ is_active: next }) });
        servicesForSelect = [];
        await loadServices();
    } catch (err) {
        alert('Не удалось изменить видимость услуги: ' + err.message);
    } finally {
        svcBusy = false;
    }
}

async function svcDelete(id) {
    const s = svcById[id];
    if (!s || svcBusy) return;
    if (!confirm(`Удалить услугу «${s.title}» безвозвратно?`)) return;
    svcBusy = true;
    try {
        await apiFetch(`/admin/services/${id}`, { method: 'DELETE' });
        if (svcEditingId === id) svcCloseForm();
        servicesForSelect = [];
        await loadServices();
    } catch (err) {
        alert('Не удалось удалить услугу: ' + err.message);
    } finally {
        svcBusy = false;
    }
}


// ===== ЗАПИСИ: кнопка «Обновить» и тихое автообновление =====
const BK_AUTO_REFRESH_MS = 60 * 1000;
let bkLastJson = '';
let bkUpdatedAt = 0;
let bkRefreshing = false;

function bkMarkUpdated() {
    bkUpdatedAt = Date.now();
    const el = document.getElementById('bkUpdated');
    if (el) el.textContent = 'Обновлено в ' + new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

async function bkRefresh() {
    if (bkRefreshing) return;
    bkRefreshing = true;
    const btn = document.getElementById('bkRefreshBtn');
    if (btn) btn.disabled = true;
    try {
        await loadBookings({ silent: true, force: true });
    } finally {
        bkRefreshing = false;
        if (btn) btn.disabled = false;
    }
}

// Не обновляем, если вкладка скрыта, открыто окно, идёт действие или набирается поиск
function bkCanAutoRefresh() {
    return bookingsLoaded
        && !document.hidden
        && document.getElementById('bookings').classList.contains('active')
        && !bookingActionBusy
        && !bkRefreshing
        && !bkSearchTimer
        && !document.querySelector('.bk-modal');
}

async function bkAutoRefresh() {
    if (!bkCanAutoRefresh()) return;
    bkRefreshing = true;
    try {
        await loadBookings({ silent: true });
    } finally {
        bkRefreshing = false;
    }
}

setInterval(bkAutoRefresh, BK_AUTO_REFRESH_MS);
document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Date.now() - bkUpdatedAt > BK_AUTO_REFRESH_MS) bkAutoRefresh();
});


// ===== ОТЗЫВЫ =====
let rvLoaded = false;
let rvById = {};
let rvEditingId = null;
let rvBusy = false;

function formError(id, msg) {
    const box = document.getElementById(id);
    if (!box) return;
    box.textContent = msg || '';
    box.style.display = msg ? 'block' : 'none';
}

async function rvLoad() {
    const box = document.getElementById('rvList');
    try {
        const list = await apiFetch('/admin/reviews');
        rvLoaded = true;
        rvRender(list || []);
    } catch (err) {
        box.innerHTML = `<div class="empty-state">Не удалось загрузить отзывы: ${escapeHtml(err.message)}</div>`;
    }
}

function rvRender(list) {
    const box = document.getElementById('rvList');
    rvById = {};
    list.forEach(r => { rvById[r.id] = r; });
    if (list.length === 0) {
        box.innerHTML = '<div class="empty-state">Отзывов пока нет. Нажмите «Добавить отзыв».</div>';
        return;
    }
    box.innerHTML = list.map(r => {
        const id = escapeHtml(r.id);
        const created = r.created_at ? formatDateTime(r.created_at).datePart : '';
        const badge = r.is_visible
            ? '<span class="status status-confirmed">На сайте</span>'
            : '<span class="status status-cancelled">Скрыт</span>';
        return `
            <div class="card${r.is_visible ? '' : ' svc-card-muted'}">
                <div class="card-header">
                    <div>
                        <h3 class="card-title">${escapeHtml(r.author_name)}</h3>
                        <p class="card-meta">${escapeHtml(created)}</p>
                    </div>
                    <div class="svc-badges">${badge}</div>
                </div>
                <p class="card-description svc-desc">${escapeHtml(r.body)}</p>
                <div class="card-actions">
                    <button class="btn btn-small" onclick="rvOpenForm('${id}')">Редактировать</button>
                    <button class="btn btn-small" onclick="rvToggleVisible('${id}')">${r.is_visible ? 'Скрыть с сайта' : 'Показать на сайте'}</button>
                    <button class="btn btn-small btn-danger" onclick="rvDelete('${id}')">Удалить</button>
                </div>
            </div>`;
    }).join('');
}

function rvOpenForm(id) {
    const r = id ? rvById[id] : null;
    if (id && !r) return;
    rvEditingId = r ? r.id : null;
    document.getElementById('rvFormTitle').textContent = r ? 'Редактирование отзыва' : 'Новый отзыв';
    document.getElementById('rvAuthor').value = r ? r.author_name : '';
    document.getElementById('rvBody').value = r ? r.body : '';
    document.getElementById('rvVisible').checked = r ? r.is_visible : true;
    formError('rvFormError', '');
    const form = document.getElementById('rvForm');
    form.style.display = 'block';
    form.scrollIntoView({ behavior: 'smooth', block: 'start' });
    document.getElementById('rvAuthor').focus();
}

function rvCloseForm() {
    rvEditingId = null;
    document.getElementById('rvForm').style.display = 'none';
}

async function rvSave() {
    if (rvBusy) return;
    const body = {
        author_name: document.getElementById('rvAuthor').value.trim(),
        body: document.getElementById('rvBody').value.trim(),
        is_visible: document.getElementById('rvVisible').checked,
    };
    if (!body.author_name) { formError('rvFormError', 'Укажите имя автора.'); return; }
    if (!body.body) { formError('rvFormError', 'Введите текст отзыва.'); return; }
    formError('rvFormError', '');
    rvBusy = true;
    const btn = document.getElementById('rvSaveBtn');
    btn.disabled = true;
    try {
        if (rvEditingId) {
            await apiFetch(`/admin/reviews/${rvEditingId}`, { method: 'PATCH', body: JSON.stringify(body) });
        } else {
            await apiFetch('/admin/reviews', { method: 'POST', body: JSON.stringify(body) });
        }
        rvCloseForm();
        await rvLoad();
    } catch (err) {
        formError('rvFormError', 'Не удалось сохранить отзыв: ' + err.message);
    } finally {
        rvBusy = false;
        btn.disabled = false;
    }
}

async function rvToggleVisible(id) {
    const r = rvById[id];
    if (!r || rvBusy) return;
    rvBusy = true;
    try {
        await apiFetch(`/admin/reviews/${id}`, { method: 'PATCH', body: JSON.stringify({ is_visible: !r.is_visible }) });
        await rvLoad();
    } catch (err) {
        alert('Не удалось изменить видимость отзыва: ' + err.message);
    } finally {
        rvBusy = false;
    }
}

async function rvDelete(id) {
    const r = rvById[id];
    if (!r || rvBusy) return;
    if (!confirm(`Удалить отзыв автора «${r.author_name}» безвозвратно?`)) return;
    rvBusy = true;
    try {
        await apiFetch(`/admin/reviews/${id}`, { method: 'DELETE' });
        if (rvEditingId === id) rvCloseForm();
        await rvLoad();
    } catch (err) {
        alert('Не удалось удалить отзыв: ' + err.message);
    } finally {
        rvBusy = false;
    }
}

// ===== НОВОСТИ И СТАТЬИ =====
const NW_KIND_LABELS = { news: 'Новость', article: 'Статья' };
let nwLoaded = false;
let nwItems = [];
let nwById = {};
let nwEditingId = null;
let nwBusy = false;

async function nwLoad() {
    const box = document.getElementById('nwList');
    try {
        nwItems = (await apiFetch('/admin/news')) || [];
        nwLoaded = true;
        nwById = {};
        nwItems.forEach(n => { nwById[n.id] = n; });
        nwRender();
    } catch (err) {
        box.innerHTML = `<div class="empty-state">Не удалось загрузить материалы: ${escapeHtml(err.message)}</div>`;
    }
}

function nwStatus(n) {
    if (!n.published_at) return '<span class="status status-pending">Черновик</span>';
    if (new Date(n.published_at) > new Date()) return '<span class="status status-pending">Запланировано</span>';
    return '<span class="status status-confirmed">Опубликовано</span>';
}

function nwRender() {
    const box = document.getElementById('nwList');
    const kind = document.getElementById('nwFilter').value;
    const list = nwItems.filter(n => !kind || n.kind === kind);
    if (list.length === 0) {
        box.innerHTML = '<div class="empty-state">Материалов пока нет. Нажмите «Добавить материал».</div>';
        return;
    }
    box.innerHTML = list.map(n => {
        const id = escapeHtml(n.id);
        const date = n.published_at ? formatDateTime(n.published_at).datePart : 'без даты';
        const text = n.summary || n.body || '';
        const short = text.length > 300 ? text.slice(0, 300) + '…' : text;
        return `
            <div class="card${n.published_at ? '' : ' svc-card-muted'}">
                <div class="card-header">
                    <div>
                        <h3 class="card-title">${escapeHtml(n.title)}</h3>
                        <p class="card-meta">${escapeHtml(NW_KIND_LABELS[n.kind] || n.kind)} • ${escapeHtml(date)}</p>
                    </div>
                    <div class="svc-badges">${nwStatus(n)}</div>
                </div>
                ${short ? `<p class="card-description svc-desc">${escapeHtml(short)}</p>` : ''}
                <div class="card-actions">
                    <button class="btn btn-small" onclick="nwOpenForm('${id}')">Редактировать</button>
                    <button class="btn btn-small" onclick="nwTogglePublish('${id}')">${n.published_at ? 'Снять с публикации' : 'Опубликовать сегодня'}</button>
                    <button class="btn btn-small btn-danger" onclick="nwDelete('${id}')">Удалить</button>
                </div>
            </div>`;
    }).join('');
}

function nwTodayKey() {
    return bkYektParts(new Date().toISOString()).date;
}

function nwOpenForm(id) {
    const n = id ? nwById[id] : null;
    if (id && !n) return;
    nwEditingId = n ? n.id : null;
    document.getElementById('nwFormTitle').textContent = n ? 'Редактирование материала' : 'Новый материал';
    document.getElementById('nwKind').value = n ? n.kind : (document.getElementById('nwFilter').value || 'news');
    document.getElementById('nwDate').value = n ? (n.published_at ? bkYektParts(n.published_at).date : '') : nwTodayKey();
    document.getElementById('nwTitle').value = n ? n.title : '';
    document.getElementById('nwSummary').value = n ? (n.summary || '') : '';
    document.getElementById('nwBody').value = n ? n.body : '';
    formError('nwFormError', '');
    const form = document.getElementById('nwForm');
    form.style.display = 'block';
    form.scrollIntoView({ behavior: 'smooth', block: 'start' });
    document.getElementById('nwTitle').focus();
}

function nwCloseForm() {
    nwEditingId = null;
    document.getElementById('nwForm').style.display = 'none';
}

async function nwSave() {
    if (nwBusy) return;
    const date = document.getElementById('nwDate').value;
    const body = {
        kind: document.getElementById('nwKind').value,
        title: document.getElementById('nwTitle').value.trim(),
        summary: document.getElementById('nwSummary').value.trim(),
        body: document.getElementById('nwBody').value.trim(),
        // Дата по Екатеринбургу, полночь: материал виден на сайте с начала этого дня.
        published_at: date ? `${date}T00:00:00+05:00` : null,
    };
    if (!body.title) { formError('nwFormError', 'Укажите заголовок.'); return; }
    if (!body.summary && !body.body) { formError('nwFormError', 'Заполните краткое описание или полный текст.'); return; }
    formError('nwFormError', '');
    nwBusy = true;
    const btn = document.getElementById('nwSaveBtn');
    btn.disabled = true;
    try {
        if (nwEditingId) {
            await apiFetch(`/admin/news/${nwEditingId}`, { method: 'PATCH', body: JSON.stringify(body) });
        } else {
            await apiFetch('/admin/news', { method: 'POST', body: JSON.stringify(body) });
        }
        nwCloseForm();
        await nwLoad();
    } catch (err) {
        formError('nwFormError', 'Не удалось сохранить материал: ' + err.message);
    } finally {
        nwBusy = false;
        btn.disabled = false;
    }
}

async function nwTogglePublish(id) {
    const n = nwById[id];
    if (!n || nwBusy) return;
    const published_at = n.published_at ? null : `${nwTodayKey()}T00:00:00+05:00`;
    nwBusy = true;
    try {
        await apiFetch(`/admin/news/${id}`, { method: 'PATCH', body: JSON.stringify({ published_at }) });
        await nwLoad();
    } catch (err) {
        alert('Не удалось изменить публикацию: ' + err.message);
    } finally {
        nwBusy = false;
    }
}

async function nwDelete(id) {
    const n = nwById[id];
    if (!n || nwBusy) return;
    if (!confirm(`Удалить «${n.title}» безвозвратно?`)) return;
    nwBusy = true;
    try {
        await apiFetch(`/admin/news/${id}`, { method: 'DELETE' });
        if (nwEditingId === id) nwCloseForm();
        await nwLoad();
    } catch (err) {
        alert('Не удалось удалить материал: ' + err.message);
    } finally {
        nwBusy = false;
    }
}
