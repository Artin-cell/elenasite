// Новости и статьи с сайта: материалы из админки (GET /api/v1/news?kind=news|article).
// Раздел и пункт меню показываются, только если есть опубликованные материалы.
(function () {
  const PAGE = 8;
  const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля',
    'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  const byId = {};

  function esc(t) {
    const d = document.createElement('div');
    d.textContent = t == null ? '' : String(t);
    return d.innerHTML;
  }

  // Дата публикации по Екатеринбургу: «3 декабря 2026»
  function fmtDate(iso) {
    const p = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Yekaterinburg', year: 'numeric', month: 'numeric', day: 'numeric',
    }).formatToParts(new Date(iso));
    const g = t => Number(p.find(x => x.type === t).value);
    return `${g('day')} ${MONTHS[g('month') - 1]} ${g('year')}`;
  }

  function preview(n) {
    const t = (n.summary || n.body || '').trim();
    return t.length > 220 ? t.slice(0, 220) + '…' : t;
  }

  function card(n) {
    byId[n.id] = n;
    const el = document.createElement('article');
    el.className = 'news-card nw-card';
    el.innerHTML = `
      <div class="news-body">
        <div class="news-date">${esc(fmtDate(n.published_at))}</div>
        <h3 class="news-title">${esc(n.title)}</h3>
        <div class="news-desc">${esc(preview(n))}</div>
      </div>
      <button type="button" class="s-more-btn nw-read">Читать полностью</button>`;
    el.querySelector('.nw-read').addEventListener('click', () => nwOpen(n.id));
    return el;
  }

  async function fetchPage(kind, offset) {
    const r = await fetch(`/api/v1/news?kind=${kind}&limit=${PAGE + 1}&offset=${offset}`);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const list = await r.json();
    return Array.isArray(list) ? list : [];
  }

  async function initSection(kind, sectionId, gridId, moreId, navId) {
    const section = document.getElementById(sectionId);
    const grid = document.getElementById(gridId);
    const more = document.getElementById(moreId);
    if (!section || !grid) return;
    let offset = 0;

    async function load() {
      const list = await fetchPage(kind, offset);
      list.slice(0, PAGE).forEach(n => grid.appendChild(card(n)));
      offset += Math.min(list.length, PAGE);
      if (more) more.hidden = list.length <= PAGE;
      return list.length;
    }

    try {
      if ((await load()) === 0) return; // нет материалов — раздел скрыт
      section.hidden = false;
      const nav = document.getElementById(navId);
      if (nav) nav.hidden = false;
      if (more) more.addEventListener('click', async () => {
        more.disabled = true;
        try { await load(); } catch (e) { console.warn('news more:', e.message); }
        more.disabled = false;
      });
    } catch (e) {
      console.warn(kind + ':', e.message); // API недоступен — раздел остаётся скрытым
    }
  }

  window.nwOpen = function (id) {
    const n = byId[id];
    if (!n) return;
    document.getElementById('nwModalDate').textContent = fmtDate(n.published_at);
    document.getElementById('nwModalTitle').textContent = n.title;
    const body = document.getElementById('nwModalBody');
    body.innerHTML = '';
    const text = (n.body || n.summary || '').trim();
    text.split(/\n{2,}/).forEach(par => {
      const p = document.createElement('p');
      p.textContent = par.trim();
      body.appendChild(p);
    });
    document.getElementById('nw-modal').classList.add('active');
    document.body.style.overflow = 'hidden';
  };

  window.nwCloseModal = function (event) {
    if (event && event.target !== event.currentTarget &&
        !event.target.classList.contains('s-modal-close') &&
        !event.target.classList.contains('s-modal-btn')) return;
    document.getElementById('nw-modal').classList.remove('active');
    document.body.style.overflow = 'auto';
  };

  function start() {
    initSection('news', 's-news', 'nwNewsGrid', 'nwNewsMore', 'navNews');
    initSection('article', 's-articles', 'nwArticlesGrid', 'nwArticlesMore', 'navArticles');
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
