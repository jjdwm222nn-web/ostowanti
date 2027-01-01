(function () {
  'use strict';

  const STORAGE_KEY = 'ostowanti_pwa_data_v1';
  const MAX_BACKUP_BYTES = 2 * 1024 * 1024; // 2 MB
  const SIZES = ['12 كيلو', '5 كيلو', '2.5 كيلو', '1.5 كيلو'];
  const INITIAL_RETAIL = ['90', '45', '25', '18'];
  const INITIAL_WHOLESALE = ['85', '40', '22', '15'];

  const NAV_ITEMS = [
    { id: 'home', label: 'الرئيسية', icon: '<path d="M3 10.5L12 3l9 7.5"/><path d="M5 9.5V20h14V9.5"/>' },
    { id: 'sale', label: 'تعبئة وبيع', icon: '<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>' },
    { id: 'cashbox', label: 'الصندوق', icon: '<rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/>' },
    { id: 'merchants', label: 'التجار', icon: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>' },
    { id: 'tank', label: 'الخزان', icon: '<path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/>' },
    { id: 'prices', label: 'الأسعار', icon: '<path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><circle cx="7" cy="7" r="1.5"/>' },
    { id: 'reports', label: 'التقارير', icon: '<path d="M18 20V10M12 20V4M6 20v-6"/>' },
  ];

  // Helpers
  function toEnglishDigits(v) {
    return String(v == null ? '' : v)
      .replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))
      .replace(/[٫،,]/g, '.');
  }

  function parseStrictNonNegative(v, allowEmpty) {
    const cleaned = toEnglishDigits(v).trim();
    if (cleaned === '') return allowEmpty ? 0 : null;
    if (!/^\d+(\.\d+)?$/.test(cleaned)) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }

  function num(v) {
    const p = parseStrictNonNegative(v, true);
    return p === null ? 0 : p;
  }

  function roundMoney(n) {
    const r = Math.round((Number(n) + Number.EPSILON) * 100) / 100;
    return Math.abs(r) < 0.005 ? 0 : r;
  }

  function money(n) {
    return roundMoney(n).toFixed(2) + ' ₪';
  }

  function sanitizeDecimal(v) {
    const c = toEnglishDigits(v).replace(/[^0-9.]/g, '');
    const p = c.split('.');
    return p.length <= 2 ? c : p[0] + '.' + p.slice(1).join('');
  }

  function sanitizeInt(v) {
    return toEnglishDigits(v).replace(/[^0-9]/g, '');
  }

  function todayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
      d.getDate()
    ).padStart(2, '0')}`;
  }

  function nowText() {
    return new Date().toLocaleString('ar', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  function makeId() {
    if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
    return Date.now() + '-' + Math.floor(Math.random() * 10000);
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeStr(v, maxLen) {
    return typeof v === 'string' ? v.slice(0, maxLen || 120) : '';
  }

  function sanitizeBackupPayload(parsed) {
    if (!parsed || typeof parsed !== 'object') return null;
    if (!Array.isArray(parsed.sales) || !Array.isArray(parsed.merchants)) return null;

    const cleanPriceArr = (arr, fallback) =>
      Array.isArray(arr) && arr.length === SIZES.length
        ? arr.map((x, i) => {
            const p = parseStrictNonNegative(x, false);
            return p === null ? fallback[i] : String(roundMoney(p));
          })
        : [...fallback];

    const sales = parsed.sales
      .filter((s) => s && typeof s === 'object' && Array.isArray(s.items))
      .slice(0, 5000)
      .map((s) => ({
        id: safeStr(String(s.id || makeId()), 80),
        invoiceNo: Number.isInteger(Number(s.invoiceNo)) && Number(s.invoiceNo) > 0 ? Number(s.invoiceNo) : null,
        type: s.type === 'تاجر' ? 'تاجر' : 'مفرق',
        merchantId: s.merchantId ? safeStr(String(s.merchantId), 80) : null,
        merchantName: s.merchantName ? safeStr(s.merchantName, 80) : null,
        items: s.items
          .filter((it) => it && typeof it === 'object' && SIZES.includes(it.name))
          .slice(0, SIZES.length)
          .map((it) => {
            const q = Math.max(0, Math.floor(num(it.qty)));
            const p = roundMoney(num(it.price));
            return { name: it.name, qty: q, price: p, total: roundMoney(q * p) };
          })
          .filter((it) => it.qty > 0),
        total: roundMoney(num(s.total)),
        cashPaid: roundMoney(num(s.cashPaid)),
        visaPaid: roundMoney(num(s.visaPaid)),
        paidNow: roundMoney(num(s.paidNow)),
        date: safeStr(s.date, 80),
        day: safeStr(s.day, 20),
      }));

    const wholesale = cleanPriceArr(parsed.wholesale, INITIAL_WHOLESALE);
    const retail = cleanPriceArr(parsed.retail, INITIAL_RETAIL);

    const merchants = parsed.merchants
      .filter((m) => m && typeof m === 'object' && typeof m.name === 'string')
      .slice(0, 2000)
      .map((m) => ({
        id: safeStr(String(m.id || makeId()), 80),
        name: safeStr(m.name.trim(), 80),
        phone: safeStr(m.phone, 30),
        prices: cleanPriceArr(m.prices, wholesale),
      }))
      .filter((m) => m.name.length > 0);

    const payments = (Array.isArray(parsed.payments) ? parsed.payments : [])
      .filter((p) => p && typeof p === 'object')
      .slice(0, 5000)
      .map((p) => ({
        id: safeStr(String(p.id || makeId()), 80),
        merchantId: safeStr(String(p.merchantId || ''), 80),
        cashAmount: roundMoney(num(p.cashAmount)),
        visaAmount: roundMoney(num(p.visaAmount)),
        amount: roundMoney(num(p.amount)),
        date: safeStr(p.date, 80),
        day: safeStr(p.day, 20),
      }))
      .filter((p) => p.merchantId && p.amount > 0);

    const expenses = (Array.isArray(parsed.expenses) ? parsed.expenses : [])
      .filter((e) => e && typeof e === 'object')
      .slice(0, 5000)
      .map((e) => ({
        id: safeStr(String(e.id || makeId()), 80),
        name: safeStr(e.name, 120),
        amount: roundMoney(num(e.amount)),
        method: e.method === 'فيزا' ? 'فيزا' : 'نقد',
        date: safeStr(e.date, 80),
        day: safeStr(e.day, 20),
      }))
      .filter((e) => e.name && e.amount > 0);

    const tankReadings = (Array.isArray(parsed.tankReadings) ? parsed.tankReadings : [])
      .filter((r) => r && typeof r === 'object')
      .slice(0, 2000)
      .map((r) => ({
        id: safeStr(String(r.id || makeId()), 80),
        amount: roundMoney(num(r.amount)),
        date: safeStr(r.date, 80),
        day: safeStr(r.day, 20),
      }));

    const tankVal = parseStrictNonNegative(parsed.tank, true);
    const tank = tankVal === null ? '0' : String(roundMoney(tankVal));

    return { sales, merchants, payments, expenses, tank, tankReadings, retail, wholesale };
  }

  // Runtime mode: 'local' (GitHub Pages / offline) or 'server' (secure multi-tenant backend)
  let serverMode = false;
  let currentUser = null;
  let adminData = { users: [], stations: [], auditLogs: [] };

  let data = {
    sales: [],
    merchants: [],
    payments: [],
    expenses: [],
    tank: '0',
    tankReadings: [],
    retail: [...INITIAL_RETAIL],
    wholesale: [...INITIAL_WHOLESALE],
  };

  const ui = {
    page: 'home',
    type: 'مفرق',
    qty: ['0', '0', '0', '0'],
    cashPaid: '',
    visaPaid: '',
    saleMerchantId: null,
    detailMerchantId: null,
    newName: '',
    newPhone: '',
    merchantEdits: [...INITIAL_WHOLESALE],
    paymentCash: '',
    paymentVisa: '',
    expenseName: '',
    expenseAmount: '',
    expenseMethod: 'نقد',
    tankInput: '0',
    editRetail: [...INITIAL_RETAIL],
    editWholesale: [...INITIAL_WHOLESALE],
    cashboxScope: 'today',
    merchantSearch: '',
  };

  let deferredInstallPrompt = null;

  async function api(method, url, body) {
    const headers = { 'X-Ostowanti-Client': '1' };
    const opts = { method, headers, credentials: 'same-origin' };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(url, opts);
    let payload = null;
    try {
      payload = await res.json();
    } catch {
      payload = {};
    }
    if (!res.ok) {
      const err = new Error(payload.error || 'حدث خطأ في الاتصال بالسيرفر.');
      err.status = res.status;
      if (res.status === 401 && url !== '/api/auth/login') {
        currentUser = null;
        render();
      }
      throw err;
    }
    return payload;
  }

  function loadLocalData() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const clean = sanitizeBackupPayload(JSON.parse(raw));
      if (clean) data = clean;
    } catch {
      showToast('تعذر قراءة البيانات المحفوظة', 'error');
    }
  }

  function persistLocal() {
    if (serverMode) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {
      showToast('تعذر حفظ البيانات محلياً (المساحة ممتلئة)', 'error');
    }
  }

  async function refreshServerBootstrap() {
    if (!serverMode || !currentUser || currentUser.role === 'super_admin') return;
    const boot = await api('GET', '/api/bootstrap');
    data = boot;
  }

  async function refreshAdminView() {
    if (!serverMode || !currentUser) return;
    if (currentUser.role === 'super_admin') {
      const [stRes, logRes] = await Promise.all([
        api('GET', '/api/admin/stations'),
        api('GET', '/api/admin/audit-logs'),
      ]);
      adminData.stations = stRes.stations || [];
      adminData.auditLogs = logRes.logs || [];
    } else if (currentUser.role === 'station_admin') {
      const [uRes, logRes] = await Promise.all([
        api('GET', '/api/station/users'),
        api('GET', '/api/station/audit-logs'),
      ]);
      adminData.users = uRes.users || [];
      adminData.auditLogs = logRes.logs || [];
    }
  }

  function showToast(msg, kind) {
    const container = document.getElementById('toasts');
    const el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.2s ease';
      setTimeout(() => el.remove(), 220);
    }, 2600);
  }

  function openModal(title, htmlBody, buttons) {
    document.getElementById('modalTitle').textContent = title;
    document.getElementById('modalBody').innerHTML = htmlBody;
    const actions = document.getElementById('modalActions');
    actions.innerHTML = '';
    buttons.forEach((b) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn ' + (b.className || 'btn-primary');
      btn.style.flex = '1';
      btn.textContent = b.label;
      btn.onclick = () => {
        closeModal();
        if (b.onClick) b.onClick();
      };
      actions.appendChild(btn);
    });
    document.getElementById('modalBackdrop').classList.add('open');
  }

  function closeModal() {
    document.getElementById('modalBackdrop').classList.remove('open');
  }

  document.getElementById('modalBackdrop').addEventListener('click', (e) => {
    if (e.target.id === 'modalBackdrop') closeModal();
  });

  function isAdmin() {
    return !serverMode || (currentUser && currentUser.role === 'station_admin');
  }

  function roleLabel(role) {
    if (role === 'super_admin') return 'مدير النظام العام';
    if (role === 'station_admin') return 'مدير المحطة';
    return 'موظف تعبئة';
  }

  function merchantBalance(id) {
    const inv = data.sales
      .filter((s) => s.merchantId === id)
      .reduce((sum, s) => sum + (s.total - s.paidNow), 0);
    const rec = data.payments
      .filter((p) => p.merchantId === id)
      .reduce((sum, p) => sum + p.amount, 0);
    return roundMoney(inv - rec);
  }

  function formatInvNo(s) {
    return s.invoiceNo ? '#' + escapeHtml(s.invoiceNo) : '#' + escapeHtml(String(s.id).slice(-6));
  }

  function currentSalePrices() {
    if (ui.type === 'مفرق') return data.retail;
    const m = data.merchants.find((x) => x.id === ui.saleMerchantId);
    return m ? m.prices : data.wholesale;
  }

  function getSaleTotals() {
    const prices = currentSalePrices();
    const total = roundMoney(ui.qty.reduce((sum, q, i) => sum + num(q) * num(prices[i]), 0));
    const count = ui.qty.reduce((sum, q) => sum + num(q), 0);
    const cash = num(ui.cashPaid);
    const visa = num(ui.visaPaid);
    const paidNow = roundMoney(cash + visa);
    const remaining = roundMoney(Math.max(0, total - paidNow));
    return { prices, total, count, cash, visa, paidNow, remaining };
  }

  function resetSale() {
    ui.qty = ['0', '0', '0', '0'];
    ui.cashPaid = '';
    ui.visaPaid = '';
    ui.saleMerchantId = null;
  }

  async function go(page) {
    if (page === 'prices') {
      ui.editRetail = [...data.retail];
      ui.editWholesale = [...data.wholesale];
    } else if (page === 'tankEdit') {
      ui.tankInput = data.tank;
    } else if (page === 'addExpense') {
      ui.expenseName = '';
      ui.expenseAmount = '';
      ui.expenseMethod = 'نقد';
    } else if (page === 'addMerchant') {
      ui.newName = '';
      ui.newPhone = '';
    } else if (page === 'admin') {
      try {
        await refreshAdminView();
      } catch (err) {
        return showToast(err.message, 'error');
      }
    }
    ui.page = page;
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function shareInvoice(invoice) {
    const lines = [
      'أسطوانتي - فاتورة تعبئة ' + (invoice.invoiceNo ? '#' + invoice.invoiceNo : '#' + String(invoice.id).slice(-6)),
      'النوع: ' + invoice.type,
      invoice.merchantName ? 'التاجر: ' + invoice.merchantName : null,
      'التاريخ: ' + invoice.date,
      '----------------',
      ...invoice.items.map((x) => `${x.name} × ${x.qty} × ${x.price} = ${money(x.total)}`),
      '----------------',
      'الإجمالي: ' + money(invoice.total),
      'نقد: ' + money(invoice.cashPaid) + ' | فيزا: ' + money(invoice.visaPaid),
      'المتبقي: ' + money(Math.max(0, invoice.total - invoice.paidNow)),
    ].filter(Boolean);
    const text = lines.join('\n');

    if (navigator.share) {
      navigator.share({ title: 'فاتورة', text }).catch(() => {});
    } else if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard
        .writeText(text)
        .then(() => showToast('تم نسخ الإيصال للحافظة', 'success'))
        .catch(() =>
          openModal(
            'نص الفاتورة',
            `<pre style="white-space:pre-wrap;font-family:inherit;margin:0">${escapeHtml(text)}</pre>`,
            [{ label: 'إغلاق' }]
          )
        );
    } else {
      openModal(
        'نص الفاتورة',
        `<pre style="white-space:pre-wrap;font-family:inherit;margin:0">${escapeHtml(text)}</pre>`,
        [{ label: 'إغلاق' }]
      );
    }
  }

  function exportBackup() {
    const blob = new Blob(
      [JSON.stringify({ app: 'ostowanti', exportedAt: new Date().toISOString(), ...data }, null, 2)],
      { type: 'application/json' }
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ostowanti-backup-${todayKey()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast('تم تنزيل النسخة الاحتياطية', 'success');
  }

  function openChangePasswordModal() {
    openModal(
      'تغيير كلمة المرور',
      `<label class="field-label" for="cpOld">كلمة المرور الحالية</label>
       <input class="input-wide" id="cpOld" type="password" autocomplete="current-password" />
       <label class="field-label" for="cpNew">كلمة المرور الجديدة (10 أحرف على الأقل، أحرف وأرقام)</label>
       <input class="input-wide" id="cpNew" type="password" autocomplete="new-password" />`,
      [
        { label: 'إلغاء', className: 'btn-outline' },
        {
          label: 'حفظ',
          className: 'btn-gold',
          onClick: async () => {
            const currentPassword = document.getElementById('cpOld').value;
            const newPassword = document.getElementById('cpNew').value;
            try {
              await api('POST', '/api/auth/change-password', { currentPassword, newPassword });
              showToast('تم تغيير كلمة المرور وإلغاء الجلسات الأخرى', 'success');
            } catch (err) {
              showToast(err.message, 'error');
            }
          },
        },
      ]
    );
  }

  function openSettingsModal() {
    if (serverMode && currentUser) {
      openModal(
        'حسابي والأمان',
        `<div class="card" style="margin-bottom:10px">
           <div><strong>${escapeHtml(currentUser.fullName)}</strong></div>
           <div class="inv-meta">@${escapeHtml(currentUser.username)} — ${escapeHtml(roleLabel(currentUser.role))}</div>
           ${currentUser.stationName ? `<div class="inv-meta">المحطة: ${escapeHtml(currentUser.stationName)}</div>` : ''}
         </div>
         <div class="btn-stack">
           ${currentUser.role !== 'super_admin' ? '<button type="button" class="btn btn-outline" id="mdlExportBtn">⬇️ تنزيل نسخة احتياطية (JSON)</button>' : ''}
           <button type="button" class="btn btn-primary" id="mdlPassBtn">🔑 تغيير كلمة المرور</button>
           <button type="button" class="btn btn-danger" id="mdlLogoutBtn">تسجيل الخروج</button>
         </div>`,
        [{ label: 'إغلاق', className: 'btn-outline' }]
      );
      const exp = document.getElementById('mdlExportBtn');
      if (exp) exp.onclick = () => { closeModal(); exportBackup(); };
      document.getElementById('mdlPassBtn').onclick = () => { closeModal(); openChangePasswordModal(); };
      document.getElementById('mdlLogoutBtn').onclick = async () => {
        closeModal();
        try { await api('POST', '/api/auth/logout'); } catch {}
        currentUser = null;
        render();
      };
      return;
    }

    openModal(
      'الإعدادات والنسخ الاحتياطي',
      `<p style="margin-top:0;color:var(--muted)">أنت تعمل في <b>الوضع المحلي الآمن</b> — جميع بياناتك محفوظة على هذا الجهاز فقط (${escapeHtml(data.sales.length)} فاتورة، ${escapeHtml(data.merchants.length)} تاجر).</p>
       <div class="btn-stack">
         <button type="button" class="btn btn-primary" id="mdlExportBtn">⬇️ تنزيل نسخة احتياطية (JSON)</button>
         <button type="button" class="btn btn-outline" id="mdlImportBtn">⬆️ استعادة نسخة احتياطية</button>
       </div>`,
      [{ label: 'إغلاق', className: 'btn-outline' }]
    );
    document.getElementById('mdlExportBtn').onclick = () => { closeModal(); exportBackup(); };
    document.getElementById('mdlImportBtn').onclick = () => {
      closeModal();
      document.getElementById('importFileInput').click();
    };
  }

  document.getElementById('importFileInput').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (file.size > MAX_BACKUP_BYTES) {
      e.target.value = '';
      return showToast('حجم الملف أكبر من الحد المسموح (2MB)', 'error');
    }
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const clean = sanitizeBackupPayload(JSON.parse(String(reader.result)));
        if (!clean) {
          return showToast('ملف النسخة الاحتياطية غير صالح', 'error');
        }
        openModal(
          'استعادة البيانات',
          `سيتم التحقق من الملف واستبدال البيانات الحالية (${escapeHtml(clean.sales.length)} فاتورة و ${escapeHtml(clean.merchants.length)} تاجر). هل تريد المتابعة؟`,
          [
            { label: 'إلغاء', className: 'btn-outline' },
            {
              label: 'استعادة',
              className: 'btn-gold',
              onClick: () => {
                data = clean;
                persistLocal();
                showToast('تمت استعادة البيانات بنجاح بعد الفحص', 'success');
                go('home');
              },
            },
          ]
        );
      } catch {
        showToast('تعذر قراءة ملف JSON', 'error');
      } finally {
        e.target.value = '';
      }
    };
    reader.readAsText(file);
  });

  function openInstallModal() {
    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
    const buttons = [{ label: 'حسناً', className: 'btn-primary' }];
    if (deferredInstallPrompt) {
      buttons.unshift({
        label: 'تثبيت الآن',
        className: 'btn-gold',
        onClick: async () => {
          deferredInstallPrompt.prompt();
          await deferredInstallPrompt.userChoice;
          deferredInstallPrompt = null;
        },
      });
    }
    openModal(
      'تثبيت أسطوانتي كتطبيق',
      `<div class="install-step"><strong>📱 على الآيفون (iOS / Safari):</strong><br/>1. افتح الرابط باستخدام متصفح <b>Safari</b>.<br/>2. اضغط زر <b>المشاركة</b>.<br/>3. اختر <b>«إضافة إلى الشاشة الرئيسية»</b> ثم <b>إضافة</b>.</div>
       <div class="install-step"><strong>🤖 على الأندرويد (Chrome):</strong><br/>اضغط <b>⋮</b> ثم <b>«تثبيت التطبيق»</b>.</div>
       <div class="install-step"><strong>💻 على الكمبيوتر:</strong><br/>اضغط أيقونة التثبيت في شريط العنوان.</div>
       ${isIOS ? '<p style="font-size:12.5px;color:var(--gold-ink);margin:6px 0 0">أنت تستخدم جهاز iOS — استخدم Safari للتثبيت.</p>' : ''}`,
      buttons
    );
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
  });

  document.getElementById('btnInstallHelp').onclick = openInstallModal;
  document.getElementById('btnSettings').onclick = openSettingsModal;

  function renderNav() {
    const topNav = document.getElementById('topNav');
    const bottomNav = document.getElementById('bottomNav');

    if (serverMode && !currentUser) {
      topNav.innerHTML = '';
      bottomNav.classList.add('hidden');
      document.body.classList.add('auth-screen');
      return;
    }

    document.body.classList.remove('auth-screen');
    bottomNav.classList.remove('hidden');

    if (serverMode && currentUser && currentUser.role === 'super_admin') {
      topNav.innerHTML = `<button type="button" class="top-nav-btn active">إدارة المحطات والأمان</button>`;
      bottomNav.innerHTML = '';
      bottomNav.classList.add('hidden');
      return;
    }

    const items = [...NAV_ITEMS];
    if (serverMode && currentUser && currentUser.role === 'station_admin') {
      items.push({ id: 'admin', label: 'الأدمن', icon: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>' });
    }

    const activeTab =
      ui.page === 'addExpense'
        ? 'cashbox'
        : ui.page === 'tankEdit'
        ? 'tank'
        : ui.page === 'addMerchant' || ui.page === 'merchantDetail'
        ? 'merchants'
        : ui.page;

    topNav.innerHTML = items
      .map(
        (n) => `<button type="button" class="top-nav-btn ${activeTab === n.id ? 'active' : ''}" data-nav="${escapeHtml(n.id)}">${escapeHtml(n.label)}</button>`
      )
      .join('');
    topNav.querySelectorAll('[data-nav]').forEach((b) => (b.onclick = () => go(b.dataset.nav)));

    const mobileIds = ['home', 'sale', 'cashbox', 'merchants', serverMode && currentUser?.role === 'station_admin' ? 'admin' : 'reports'];
    const mobileTabs = items.filter((x) => mobileIds.includes(x.id));
    bottomNav.innerHTML = mobileTabs
      .map(
        (n) => `<button type="button" class="bnav-btn ${activeTab === n.id ? 'active' : ''}" data-nav="${escapeHtml(n.id)}">
          <span class="bnav-icon-wrap"><svg viewBox="0 0 24 24">${n.icon}</svg></span>
          <span>${escapeHtml(n.label)}</span>
        </button>`
      )
      .join('');
    bottomNav.querySelectorAll('[data-nav]').forEach((b) => (b.onclick = () => go(b.dataset.nav)));
  }

  function renderLogin(root) {
    root.innerHTML = `
      <div class="login-wrap">
        <div class="login-hero">
          <img src="./icons/apple-touch-icon.png" alt="أسطوانتي" />
          <h2>تسجيل الدخول</h2>
          <p>اتصال آمن ومشفّر • بيانات كل محطة معزولة بالكامل</p>
        </div>
        <div class="card">
          <form id="loginForm">
            <label class="field-label" for="loginUser">اسم المستخدم</label>
            <input class="input-wide" id="loginUser" autocomplete="username" autocapitalize="none" required />
            <label class="field-label" for="loginPass">كلمة المرور</label>
            <input class="input-wide" id="loginPass" type="password" autocomplete="current-password" required />
            <button type="submit" class="btn btn-gold" id="loginSubmit">دخول آمن</button>
          </form>
        </div>
        <p style="text-align:center;font-size:12px;color:var(--muted)">تُقفل المحاولات تلقائياً لمدة 15 دقيقة بعد 5 محاولات خاطئة ويتم تسجيل أي نشاط مشبوه.</p>
      </div>
    `;
    document.getElementById('loginForm').onsubmit = async (e) => {
      e.preventDefault();
      const btn = document.getElementById('loginSubmit');
      btn.disabled = true;
      try {
        const username = document.getElementById('loginUser').value.trim();
        const password = document.getElementById('loginPass').value;
        const res = await api('POST', '/api/auth/login', { username, password });
        currentUser = res.user;
        if (currentUser.role === 'super_admin') {
          await refreshAdminView();
          ui.page = 'superAdmin';
        } else {
          await refreshServerBootstrap();
          ui.page = 'home';
        }
        showToast('أهلاً بك ' + currentUser.fullName, 'success');
        render();
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    };
  }

  function invoiceCardHtml(s) {
    const rem = roundMoney(Math.max(0, s.total - s.paidNow));
    return `<div class="card">
      <div class="inv-head">
        <div>
          <strong>فاتورة ${formatInvNo(s)}</strong>
          <span class="badge ${s.type === 'مفرق' ? 'retail' : 'merchant'}">${escapeHtml(s.type)}</span>
          ${rem > 0 ? `<span class="badge debt">ذمة ${money(rem)}</span>` : ''}
        </div>
        <span style="font-size:12px;color:var(--muted)">${escapeHtml(s.date)}</span>
      </div>
      ${s.merchantName ? `<div style="font-size:13.5px;font-weight:700;margin-bottom:6px;color:var(--brand)">التاجر: ${escapeHtml(s.merchantName)}</div>` : ''}
      ${s.items
        .map(
          (x) => `<div class="inv-item"><span>${escapeHtml(x.name)} × ${escapeHtml(x.qty)} × ${escapeHtml(x.price)}</span><strong>${money(x.total)}</strong></div>`
        )
        .join('')}
      <div class="inv-total">${money(s.total)}</div>
      <div class="inv-meta">نقد: ${money(s.cashPaid)} &nbsp;|&nbsp; فيزا: ${money(s.visaPaid)} &nbsp;|&nbsp; المتبقي: ${money(rem)}</div>
      <div class="btn-row">
        <button type="button" class="btn-sm gold" data-share-inv="${escapeHtml(s.id)}">📤 مشاركة</button>
        ${isAdmin() ? `<button type="button" class="btn-sm danger" data-del-inv="${escapeHtml(s.id)}">حذف</button>` : ''}
      </div>
    </div>`;
  }

  function bindInvoiceActions(root) {
    root.querySelectorAll('[data-share-inv]').forEach((b) => {
      b.onclick = () => {
        const inv = data.sales.find((s) => String(s.id) === b.dataset.shareInv);
        if (inv) shareInvoice(inv);
      };
    });
    root.querySelectorAll('[data-del-inv]').forEach((b) => {
      b.onclick = () => {
        const inv = data.sales.find((s) => String(s.id) === b.dataset.delInv);
        if (!inv) return;
        openModal('تأكيد الحذف', `هل تريد حذف الفاتورة ${formatInvNo(inv)}؟`, [
          { label: 'إلغاء', className: 'btn-outline' },
          {
            label: 'حذف',
            className: 'btn-danger',
            onClick: async () => {
              try {
                if (serverMode) {
                  await api('DELETE', `/api/sales/${encodeURIComponent(inv.id)}`);
                  await refreshServerBootstrap();
                } else {
                  data.sales = data.sales.filter((s) => s.id !== inv.id);
                  persistLocal();
                }
                showToast('تم حذف الفاتورة');
                render();
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
          },
        ]);
      };
    });
  }

  function renderSuperAdmin(root) {
    root.innerHTML = `
      <h2 class="page-title">إدارة المحطات (سوبر أدمن)</h2>
      <div class="security-banner">
        <span>🛡️ جميع المحطات معزولة تماماً بـ station_id</span>
        <span>${escapeHtml(adminData.stations.length)} محطة</span>
      </div>

      <h3 class="section-title">إنشاء محطة جديدة + حساب مديرها</h3>
      <div class="card">
        <form id="createStationForm">
          <label class="field-label">اسم المحطة</label>
          <input class="input-wide" id="stName" placeholder="مثلاً: محطة النور" required />
          <label class="field-label">رمز المحطة (إنجليزي صغير وشرطة فقط)</label>
          <input class="input-wide" id="stSlug" placeholder="noor-gas" required />
          <label class="field-label">اسم مدير المحطة</label>
          <input class="input-wide" id="stAdminName" placeholder="أحمد..." required />
          <label class="field-label">اسم مستخدم المدير</label>
          <input class="input-wide" id="stAdminUser" placeholder="noor_admin" required />
          <label class="field-label">كلمة مرور المدير (10 أحرف فأكثر، أحرف وأرقام)</label>
          <input class="input-wide" id="stAdminPass" type="password" required />
          <button type="submit" class="btn btn-gold">إنشاء المحطة</button>
        </form>
      </div>

      <h3 class="section-title">المحطات المسجلة</h3>
      ${adminData.stations
        .map(
          (st) => `<div class="card">
            <div class="inv-head">
              <div><strong>${escapeHtml(st.name)}</strong> <span class="badge info">${escapeHtml(st.slug)}</span></div>
              <span class="badge ${st.status === 'active' ? 'retail' : 'debt'}">${st.status === 'active' ? 'فعّالة' : 'موقوفة'}</span>
            </div>
            <div class="inv-meta">المستخدمون: ${escapeHtml(st.user_count)} | الفواتير: ${escapeHtml(st.sale_count)}</div>
            <div class="btn-row">
              <button type="button" class="btn-sm ${st.status === 'active' ? 'danger' : 'brand'}" data-toggle-st="${escapeHtml(st.id)}" data-next-st="${st.status === 'active' ? 'suspended' : 'active'}">
                ${st.status === 'active' ? 'إيقاف المحطة' : 'تفعيل المحطة'}
              </button>
            </div>
          </div>`
        )
        .join('') || '<div class="empty-state">لا توجد محطات مسجلة بعد.</div>'}

      <h3 class="section-title">سجل الحركات الأمنية العام</h3>
      ${renderAuditList(adminData.auditLogs)}
    `;

    document.getElementById('createStationForm').onsubmit = async (e) => {
      e.preventDefault();
      try {
        await api('POST', '/api/admin/stations', {
          name: document.getElementById('stName').value.trim(),
          slug: document.getElementById('stSlug').value.trim().toLowerCase(),
          adminFullName: document.getElementById('stAdminName').value.trim(),
          adminUsername: document.getElementById('stAdminUser').value.trim(),
          adminPassword: document.getElementById('stAdminPass').value,
        });
        showToast('تم إنشاء المحطة بنجاح', 'success');
        await refreshAdminView();
        render();
      } catch (err) {
        showToast(err.message, 'error');
      }
    };

    root.querySelectorAll('[data-toggle-st]').forEach((b) => {
      b.onclick = async () => {
        try {
          await api('PATCH', `/api/admin/stations/${encodeURIComponent(b.dataset.toggleSt)}/status`, {
            status: b.dataset.nextSt,
          });
          showToast('تم تحديث حالة المحطة', 'success');
          await refreshAdminView();
          render();
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
    });
  }

  function renderAuditList(logs) {
    if (!logs || logs.length === 0) {
      return '<div class="empty-state">لا توجد سجلات بعد.</div>';
    }
    return logs
      .slice(0, 60)
      .map((l) => {
        const cls = l.severity === 'critical' ? 'debt' : l.severity === 'warning' ? 'merchant' : 'info';
        return `<div class="card" style="padding:11px 13px">
          <div class="inv-head" style="margin-bottom:4px">
            <strong style="font-size:13px">${escapeHtml(l.action)}</strong>
            <span class="badge ${cls}">${escapeHtml(l.severity)}</span>
          </div>
          <div class="inv-meta">المستخدم: ${escapeHtml(l.username || '-')} | IP: ${escapeHtml(l.ip || '-')} | ${escapeHtml(l.created_at)}</div>
          ${l.details ? `<div class="inv-meta" style="font-size:11.5px">${escapeHtml(l.details)}</div>` : ''}
        </div>`;
      })
      .join('');
  }

  function renderStationAdmin(root) {
    root.innerHTML = `
      <h2 class="page-title">إدارة المحطة والأمان</h2>
      <h3 class="section-title">إضافة موظف / مدير داخل محطتك فقط</h3>
      <div class="card">
        <form id="createUserForm">
          <label class="field-label">الاسم الكامل</label>
          <input class="input-wide" id="uFullName" required />
          <label class="field-label">اسم المستخدم</label>
          <input class="input-wide" id="uName" required />
          <label class="field-label">الدور</label>
          <select class="select-wide" id="uRole">
            <option value="cashier">موظف تعبئة (بدون حذف أو تعديل أسعار)</option>
            <option value="station_admin">مدير محطة</option>
          </select>
          <label class="field-label">كلمة المرور (10 أحرف فأكثر، أحرف وأرقام)</label>
          <input class="input-wide" id="uPass" type="password" required />
          <button type="submit" class="btn btn-gold">إضافة الحساب</button>
        </form>
      </div>

      <h3 class="section-title">حسابات المحطة</h3>
      ${adminData.users
        .map(
          (u) => `<div class="card">
            <div class="inv-head">
              <div><strong>${escapeHtml(u.full_name)}</strong> <span class="badge info">${escapeHtml(roleLabel(u.role))}</span></div>
              <span class="badge ${u.is_active ? 'retail' : 'debt'}">${u.is_active ? 'فعّال' : 'موقوف'}</span>
            </div>
            <div class="inv-meta">@${escapeHtml(u.username)} | آخر دخول: ${escapeHtml(u.last_login_at || 'لم يدخل بعد')}</div>
            ${
              u.id !== currentUser.id
                ? `<div class="btn-row"><button type="button" class="btn-sm ${u.is_active ? 'danger' : 'brand'}" data-toggle-u="${escapeHtml(u.id)}" data-next-u="${u.is_active ? '0' : '1'}">${u.is_active ? 'إيقاف الحساب' : 'تفعيل الحساب'}</button></div>`
                : ''
            }
          </div>`
        )
        .join('')}

      <h3 class="section-title">سجل حركات المحطة الأمنية</h3>
      ${renderAuditList(adminData.auditLogs)}
    `;

    document.getElementById('createUserForm').onsubmit = async (e) => {
      e.preventDefault();
      try {
        await api('POST', '/api/station/users', {
          fullName: document.getElementById('uFullName').value.trim(),
          username: document.getElementById('uName').value.trim(),
          role: document.getElementById('uRole').value,
          password: document.getElementById('uPass').value,
        });
        showToast('تم إنشاء الحساب بنجاح', 'success');
        await refreshAdminView();
        render();
      } catch (err) {
        showToast(err.message, 'error');
      }
    };

    root.querySelectorAll('[data-toggle-u]').forEach((b) => {
      b.onclick = async () => {
        try {
          await api('PATCH', `/api/station/users/${encodeURIComponent(b.dataset.toggleU)}/status`, {
            isActive: b.dataset.nextU === '1',
          });
          showToast('تم تحديث حالة الحساب', 'success');
          await refreshAdminView();
          render();
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
    });
  }

  function renderHome(root) {
    const totalSales = roundMoney(data.sales.reduce((a, s) => a + s.total, 0));
    const totalPaid = roundMoney(data.sales.reduce((a, s) => a + s.paidNow, 0));
    const countAll = data.sales.reduce((sum, s) => sum + s.items.reduce((a, x) => a + x.qty, 0), 0);
    const totalDebt = roundMoney(data.merchants.reduce((a, m) => a + merchantBalance(m.id), 0));

    root.innerHTML = `
      ${
        serverMode && currentUser
          ? `<div class="security-banner">
               <span>🔐 ${escapeHtml(currentUser.stationName || '')} — ${escapeHtml(roleLabel(currentUser.role))}</span>
               <span>اتصال محمي بالسيرفر</span>
             </div>`
          : ''
      }
      <h2 class="page-title">لوحة المحطة</h2>
      <div class="kpi-grid">
        <div class="kpi-card"><div class="kpi-label">إجمالي الفواتير</div><div class="kpi-value">${money(totalSales)}</div></div>
        <div class="kpi-card"><div class="kpi-label">المدفوع عند الإصدار</div><div class="kpi-value">${money(totalPaid)}</div></div>
        <div class="kpi-card"><div class="kpi-label">ديون التجار</div><div class="kpi-value ${totalDebt > 0 ? 'danger' : ''}">${money(totalDebt)}</div></div>
        <div class="kpi-card"><div class="kpi-label">عدد الفواتير</div><div class="kpi-value brand">${escapeHtml(data.sales.length)}</div></div>
        <div class="kpi-card"><div class="kpi-label">إجمالي التعبئات</div><div class="kpi-value brand">${escapeHtml(countAll)} أسطوانة</div></div>
        <div class="kpi-card"><div class="kpi-label">آخر قراءة للخزان</div><div class="kpi-value gold">${escapeHtml(data.tank)} طن</div></div>
      </div>

      <div class="actions-grid">
        <button type="button" class="btn btn-gold" data-go="sale">＋ فاتورة جديدة</button>
        <button type="button" class="btn btn-primary" data-go="cashbox">الصندوق اليومي</button>
        <button type="button" class="btn btn-outline" data-go="tank">الخزان (${escapeHtml(data.tank)})</button>
        <button type="button" class="btn btn-outline" data-go="prices">الأسعار</button>
      </div>

      <h3 class="section-title">آخر الفواتير</h3>
      ${data.sales.length === 0 ? '<div class="empty-state">لا توجد فواتير حتى الآن. ابدأ بإنشاء أول فاتورة تعبئة.</div>' : data.sales.slice(0, 10).map(invoiceCardHtml).join('')}
    `;

    root.querySelectorAll('[data-go]').forEach((b) => (b.onclick = () => go(b.dataset.go)));
    bindInvoiceActions(root);
  }

  function renderSale(root) {
    const { prices, total, count, paidNow, remaining } = getSaleTotals();

    root.innerHTML = `
      <h2 class="page-title">فاتورة تعبئة جديدة</h2>
      <div class="note">أدخل الكميات الفعلية. يمكن إضافة أكثر من حجم في نفس الفاتورة. زبون المفرق لا يُسجل عليه دين.${serverMode ? ' الأسعار والإجمالي يُعاد حسابها على السيرفر تلقائياً.' : ''}</div>

      <div class="segmented">
        <button type="button" class="seg-btn ${ui.type === 'مفرق' ? 'active' : ''}" data-type="مفرق">مفرق</button>
        <button type="button" class="seg-btn ${ui.type === 'تاجر' ? 'active' : ''}" data-type="تاجر">تاجر</button>
      </div>

      ${
        ui.type === 'تاجر'
          ? `<h3 class="section-title">اختر التاجر</h3>
             ${
               data.merchants.length === 0
                 ? `<div class="empty-state">لا يوجد تجار بعد.<div style="margin-top:10px"><button type="button" class="btn-sm gold" id="goAddMerchant">＋ إضافة تاجر</button></div></div>`
                 : data.merchants
                     .map(
                       (m) => `<div class="card clickable ${ui.saleMerchantId === m.id ? 'selected' : ''}" data-pick-merchant="${escapeHtml(m.id)}">
                         <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
                           <strong style="font-size:15.5px">${escapeHtml(m.name)}</strong>
                           <span style="font-size:13px;font-weight:700;color:${merchantBalance(m.id) > 0 ? 'var(--danger)' : 'var(--success)'}">الرصيد: ${money(merchantBalance(m.id))}</span>
                         </div>
                         ${ui.saleMerchantId === m.id ? '<span class="link-text">تم اختيار التاجر ✓</span>' : ''}
                       </div>`
                     )
                     .join('')
             }`
          : ''
      }

      <h3 class="section-title">الأحجام والكميات</h3>
      ${SIZES.map(
        (s, i) => `<div class="size-row">
          <div class="size-info">
            <div class="size-name">${escapeHtml(s)}</div>
            <div class="size-price">السعر: ${escapeHtml(prices[i])} ₪</div>
          </div>
          <div class="qty-control">
            <button type="button" class="stepper-btn" data-step-inc="${i}">+</button>
            <input class="input-num" inputmode="numeric" data-qty="${i}" value="${escapeHtml(ui.qty[i])}" aria-label="كمية ${escapeHtml(s)}" />
            <button type="button" class="stepper-btn" data-step-dec="${i}">−</button>
          </div>
        </div>`
      ).join('')}

      <div class="kpi-grid" style="margin-top:14px">
        <div class="kpi-card"><div class="kpi-label">عدد الأسطوانات</div><div class="kpi-value brand" id="saleCount">${escapeHtml(count)}</div></div>
        <div class="kpi-card"><div class="kpi-label">إجمالي الفاتورة</div><div class="kpi-value" id="saleTotal">${money(total)}</div></div>
      </div>

      <h3 class="section-title">طريقة الدفع</h3>
      <div class="btn-row" style="margin-bottom:10px">
        <button type="button" class="btn-sm brand" id="fillCash">كامل نقداً</button>
        <button type="button" class="btn-sm gold" id="fillVisa">كامل فيزا</button>
        <button type="button" class="btn-sm muted" id="clearPay">مسح</button>
      </div>

      <label class="field-label" for="cashPaidInput">المبلغ المدفوع نقداً (₪)</label>
      <input class="input-wide" id="cashPaidInput" inputmode="decimal" placeholder="0.00" value="${escapeHtml(ui.cashPaid)}" />

      <label class="field-label" for="visaPaidInput">المبلغ المدفوع فيزا (₪)</label>
      <input class="input-wide" id="visaPaidInput" inputmode="decimal" placeholder="0.00" value="${escapeHtml(ui.visaPaid)}" />

      <div class="card">
        <div class="summary-row"><span>مجموع المدفوع</span><strong id="salePaid" style="color:var(--success)">${money(paidNow)}</strong></div>
        <div class="summary-row"><span>المتبقي على الفاتورة</span><strong id="saleRem" style="color:${remaining > 0 ? 'var(--danger)' : 'var(--success)'}">${money(remaining)}</strong></div>
      </div>

      <div class="btn-stack">
        <button type="button" class="btn btn-gold" id="saveInvoiceBtn">تأكيد وحفظ فاتورة التعبئة</button>
        <button type="button" class="btn btn-outline" id="cancelSaleBtn">إلغاء وتفريغ الفاتورة</button>
      </div>
    `;

    function syncSaleSummary() {
      const st = getSaleTotals();
      document.getElementById('saleCount').textContent = st.count;
      document.getElementById('saleTotal').textContent = money(st.total);
      document.getElementById('salePaid').textContent = money(st.paidNow);
      const remEl = document.getElementById('saleRem');
      remEl.textContent = money(st.remaining);
      remEl.style.color = st.remaining > 0 ? 'var(--danger)' : 'var(--success)';
    }

    root.querySelectorAll('[data-type]').forEach((b) => {
      b.onclick = () => {
        ui.type = b.dataset.type;
        ui.cashPaid = '';
        ui.visaPaid = '';
        ui.saleMerchantId = null;
        render();
      };
    });

    const goAddM = document.getElementById('goAddMerchant');
    if (goAddM) goAddM.onclick = () => go('addMerchant');

    root.querySelectorAll('[data-pick-merchant]').forEach((el) => {
      el.onclick = () => {
        ui.saleMerchantId = el.dataset.pickMerchant;
        render();
      };
    });

    root.querySelectorAll('[data-step-inc]').forEach((b) => {
      b.onclick = () => {
        const idx = Number(b.dataset.stepInc);
        ui.qty[idx] = String(num(ui.qty[idx]) + 1);
        root.querySelector(`[data-qty="${idx}"]`).value = ui.qty[idx];
        syncSaleSummary();
      };
    });

    root.querySelectorAll('[data-step-dec]').forEach((b) => {
      b.onclick = () => {
        const idx = Number(b.dataset.stepDec);
        ui.qty[idx] = String(Math.max(0, num(ui.qty[idx]) - 1));
        root.querySelector(`[data-qty="${idx}"]`).value = ui.qty[idx];
        syncSaleSummary();
      };
    });

    root.querySelectorAll('[data-qty]').forEach((inp) => {
      inp.oninput = () => {
        const idx = Number(inp.dataset.qty);
        const clean = sanitizeInt(inp.value);
        inp.value = clean;
        ui.qty[idx] = clean === '' ? '0' : clean;
        syncSaleSummary();
      };
    });

    const cashInp = document.getElementById('cashPaidInput');
    const visaInp = document.getElementById('visaPaidInput');
    cashInp.oninput = () => {
      ui.cashPaid = sanitizeDecimal(cashInp.value);
      cashInp.value = ui.cashPaid;
      syncSaleSummary();
    };
    visaInp.oninput = () => {
      ui.visaPaid = sanitizeDecimal(visaInp.value);
      visaInp.value = ui.visaPaid;
      syncSaleSummary();
    };

    document.getElementById('fillCash').onclick = () => {
      const st = getSaleTotals();
      ui.cashPaid = st.total > 0 ? String(st.total) : '';
      ui.visaPaid = '';
      cashInp.value = ui.cashPaid;
      visaInp.value = '';
      syncSaleSummary();
    };

    document.getElementById('fillVisa').onclick = () => {
      const st = getSaleTotals();
      ui.visaPaid = st.total > 0 ? String(st.total) : '';
      ui.cashPaid = '';
      visaInp.value = ui.visaPaid;
      cashInp.value = '';
      syncSaleSummary();
    };

    document.getElementById('clearPay').onclick = () => {
      ui.cashPaid = '';
      ui.visaPaid = '';
      cashInp.value = '';
      visaInp.value = '';
      syncSaleSummary();
    };

    document.getElementById('saveInvoiceBtn').onclick = async () => {
      const st = getSaleTotals();
      if (st.count === 0) return showToast('أدخل الكميات أولاً', 'error');
      const m = data.merchants.find((x) => x.id === ui.saleMerchantId);
      if (ui.type === 'تاجر' && !m) return showToast('اختر التاجر أولاً', 'error');

      const pc = parseStrictNonNegative(ui.cashPaid, true);
      const pv = parseStrictNonNegative(ui.visaPaid, true);
      if (pc === null || pv === null) return showToast('تأكد من مبالغ الدفع', 'error');

      if (ui.type === 'مفرق' && Math.abs(st.paidNow - st.total) > 0.009) {
        return openModal(
          'لا يمكن حفظ الفاتورة',
          'زبون المفرق لا يُسجل عليه دين. يجب أن يساوي مجموع النقد والفيزا قيمة الفاتورة.',
          [{ label: 'فهمت' }]
        );
      }

      if (ui.type === 'تاجر' && st.paidNow - st.total > 0.009) {
        return showToast('المبلغ المدفوع أكبر من قيمة الفاتورة', 'error');
      }

      try {
        let invoice = null;
        if (serverMode) {
          const items = SIZES.map((size, i) => ({ size, qty: num(ui.qty[i]) })).filter((x) => x.qty > 0);
          const created = await api('POST', '/api/sales', {
            type: ui.type,
            merchantId: ui.type === 'تاجر' ? m.id : null,
            items,
            cashPaid: roundMoney(pc),
            visaPaid: roundMoney(pv),
          });
          await refreshServerBootstrap();
          invoice = data.sales.find((s) => s.id === created.id) || null;
        } else {
          const nextNo = data.sales.reduce((max, s) => Math.max(max, Number(s.invoiceNo) || 0), 0) + 1;
          invoice = {
            id: makeId(),
            invoiceNo: nextNo,
            type: ui.type,
            merchantId: ui.type === 'تاجر' ? m.id : null,
            merchantName: ui.type === 'تاجر' ? m.name : null,
            items: SIZES.map((name, i) => {
              const q = num(ui.qty[i]);
              const p = roundMoney(num(st.prices[i]));
              return { name, qty: q, price: p, total: roundMoney(q * p) };
            }).filter((x) => x.qty > 0),
            total: st.total,
            cashPaid: roundMoney(pc),
            visaPaid: roundMoney(pv),
            paidNow: st.paidNow,
            date: nowText(),
            day: todayKey(),
          };
          data.sales.unshift(invoice);
          persistLocal();
        }

        resetSale();
        showToast('تم حفظ فاتورة التعبئة', 'success');
        if (invoice) {
          openModal('تم حفظ الفاتورة', `الفاتورة ${formatInvNo(invoice)} بقيمة ${money(invoice.total)} حُفظت بنجاح.`, [
            { label: 'مشاركة الإيصال', className: 'btn-gold', onClick: () => shareInvoice(invoice) },
            { label: 'الرئيسية', className: 'btn-primary', onClick: () => go('home') },
          ]);
        } else {
          go('home');
        }
      } catch (err) {
        showToast(err.message, 'error');
      }
    };

    document.getElementById('cancelSaleBtn').onclick = () => {
      resetSale();
      go('home');
    };
  }

  function renderCashbox(root) {
    const day = todayKey();
    const sSales = ui.cashboxScope === 'today' ? data.sales.filter((s) => s.day === day) : data.sales;
    const sPays = ui.cashboxScope === 'today' ? data.payments.filter((p) => p.day === day) : data.payments;
    const sExps = ui.cashboxScope === 'today' ? data.expenses.filter((e) => e.day === day) : data.expenses;

    const cashSales = roundMoney(sSales.reduce((a, s) => a + s.cashPaid, 0));
    const visaSales = roundMoney(sSales.reduce((a, s) => a + s.visaPaid, 0));
    const cashPays = roundMoney(sPays.reduce((a, p) => a + p.cashAmount, 0));
    const visaPays = roundMoney(sPays.reduce((a, p) => a + p.visaAmount, 0));
    const cashIn = roundMoney(cashSales + cashPays);
    const visaIn = roundMoney(visaSales + visaPays);
    const cashExp = roundMoney(sExps.filter((e) => e.method === 'نقد').reduce((a, e) => a + e.amount, 0));
    const visaExp = roundMoney(sExps.filter((e) => e.method === 'فيزا').reduce((a, e) => a + e.amount, 0));
    const netCash = roundMoney(cashIn - cashExp);
    const netVisa = roundMoney(visaIn - visaExp);
    const totalDebt = roundMoney(data.merchants.reduce((a, m) => a + merchantBalance(m.id), 0));

    root.innerHTML = `
      <h2 class="page-title">الصندوق</h2>
      <div class="segmented">
        <button type="button" class="seg-btn ${ui.cashboxScope === 'today' ? 'active' : ''}" data-scope="today">اليوم فقط</button>
        <button type="button" class="seg-btn ${ui.cashboxScope === 'all' ? 'active' : ''}" data-scope="all">كل الأيام</button>
      </div>

      <div class="note">${ui.cashboxScope === 'today' ? 'تعرض هذه الأرقام حركة اليوم الحالي فقط، وتشمل المقبوضات الفعلية وليس الديون غير المسددة.' : 'تعرض هذه الأرقام إجمالي حركة الصندوق لكل الأيام المسجلة.'}</div>

      <div class="kpi-grid">
        <div class="kpi-card"><div class="kpi-label">مبيعات نقدية</div><div class="kpi-value">${money(cashSales)}</div></div>
        <div class="kpi-card"><div class="kpi-label">مبيعات فيزا</div><div class="kpi-value">${money(visaSales)}</div></div>
        <div class="kpi-card"><div class="kpi-label">تسديد ديون نقداً</div><div class="kpi-value">${money(cashPays)}</div></div>
        <div class="kpi-card"><div class="kpi-label">تسديد ديون فيزا</div><div class="kpi-value">${money(visaPays)}</div></div>
        <div class="kpi-card"><div class="kpi-label">إجمالي المقبوضات النقدية</div><div class="kpi-value brand">${money(cashIn)}</div></div>
        <div class="kpi-card"><div class="kpi-label">إجمالي المقبوضات بالفيزا</div><div class="kpi-value brand">${money(visaIn)}</div></div>
      </div>

      <h3 class="section-title">المصروفات والصافي</h3>
      <div class="kpi-grid">
        <div class="kpi-card"><div class="kpi-label">مصروفات نقدية</div><div class="kpi-value danger">${money(cashExp)}</div></div>
        <div class="kpi-card"><div class="kpi-label">مصروفات فيزا</div><div class="kpi-value danger">${money(visaExp)}</div></div>
        <div class="kpi-card"><div class="kpi-label">صافي النقد</div><div class="kpi-value">${money(netCash)}</div></div>
        <div class="kpi-card"><div class="kpi-label">صافي الفيزا</div><div class="kpi-value">${money(netVisa)}</div></div>
        <div class="kpi-card"><div class="kpi-label">الصافي الكلي</div><div class="kpi-value">${money(netCash + netVisa)}</div></div>
        <div class="kpi-card"><div class="kpi-label">ديون التجار (ليست نقداً)</div><div class="kpi-value gold">${money(totalDebt)}</div></div>
      </div>

      <button type="button" class="btn btn-gold" id="btnAddExpense">＋ تسجيل مصروف جديد</button>

      <h3 class="section-title">${ui.cashboxScope === 'today' ? 'مصروفات اليوم المسجلة' : 'كل المصروفات المسجلة'}</h3>
      ${
        sExps.length === 0
          ? '<div class="empty-state">لا توجد مصروفات مسجلة في هذه الفترة.</div>'
          : sExps
              .map(
                (e) => `<div class="card">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
                    <strong>${escapeHtml(e.name)}</strong>
                    <span style="color:var(--danger);font-weight:800">${money(e.amount)}</span>
                  </div>
                  <div class="inv-meta">الدفع: ${escapeHtml(e.method)} &nbsp;|&nbsp; ${escapeHtml(e.date)}</div>
                  ${isAdmin() ? `<div class="btn-row"><button type="button" class="btn-sm danger" data-del-exp="${escapeHtml(e.id)}">حذف</button></div>` : ''}
                </div>`
              )
              .join('')
      }
    `;

    root.querySelectorAll('[data-scope]').forEach((b) => {
      b.onclick = () => {
        ui.cashboxScope = b.dataset.scope;
        render();
      };
    });
    document.getElementById('btnAddExpense').onclick = () => go('addExpense');
    root.querySelectorAll('[data-del-exp]').forEach((b) => {
      b.onclick = () => {
        const exp = data.expenses.find((e) => String(e.id) === b.dataset.delExp);
        if (!exp) return;
        openModal('تأكيد الحذف', `هل تريد حذف المصروف «${escapeHtml(exp.name)}»؟`, [
          { label: 'إلغاء', className: 'btn-outline' },
          {
            label: 'حذف',
            className: 'btn-danger',
            onClick: async () => {
              try {
                if (serverMode) {
                  await api('DELETE', `/api/expenses/${encodeURIComponent(exp.id)}`);
                  await refreshServerBootstrap();
                } else {
                  data.expenses = data.expenses.filter((e) => e.id !== exp.id);
                  persistLocal();
                }
                showToast('تم حذف المصروف');
                render();
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
          },
        ]);
      };
    });
  }

  function renderAddExpense(root) {
    root.innerHTML = `
      <h2 class="page-title">تسجيل مصروف</h2>
      <div class="card">
        <label class="field-label" for="expName">وصف المصروف</label>
        <input class="input-wide" id="expName" placeholder="مثلاً: ديزل، أجرة نقل، ضيافة..." value="${escapeHtml(ui.expenseName)}" />

        <label class="field-label" for="expAmount">المبلغ (₪)</label>
        <input class="input-wide" id="expAmount" inputmode="decimal" placeholder="0.00" value="${escapeHtml(ui.expenseAmount)}" />

        <label class="field-label">طريقة الدفع</label>
        <div class="segmented">
          <button type="button" class="seg-btn ${ui.expenseMethod === 'نقد' ? 'active' : ''}" data-em="نقد">نقد</button>
          <button type="button" class="seg-btn ${ui.expenseMethod === 'فيزا' ? 'active' : ''}" data-em="فيزا">فيزا</button>
        </div>
      </div>
      <div class="btn-stack">
        <button type="button" class="btn btn-gold" id="saveExpBtn">حفظ المصروف</button>
        <button type="button" class="btn btn-outline" id="cancelExpBtn">إلغاء</button>
      </div>
    `;
    const nameInp = document.getElementById('expName');
    const amtInp = document.getElementById('expAmount');
    nameInp.oninput = () => (ui.expenseName = nameInp.value);
    amtInp.oninput = () => {
      ui.expenseAmount = sanitizeDecimal(amtInp.value);
      amtInp.value = ui.expenseAmount;
    };
    root.querySelectorAll('[data-em]').forEach((b) => {
      b.onclick = () => {
        ui.expenseMethod = b.dataset.em;
        render();
      };
    });
    document.getElementById('saveExpBtn').onclick = async () => {
      const amt = parseStrictNonNegative(ui.expenseAmount, false);
      if (!ui.expenseName.trim() || amt === null || amt <= 0) {
        return showToast('أدخل وصف المصروف ومبلغاً صحيحاً', 'error');
      }
      try {
        if (serverMode) {
          await api('POST', '/api/expenses', {
            name: ui.expenseName.trim(),
            amount: roundMoney(amt),
            method: ui.expenseMethod,
          });
          await refreshServerBootstrap();
        } else {
          data.expenses.unshift({
            id: makeId(),
            name: ui.expenseName.trim(),
            amount: roundMoney(amt),
            method: ui.expenseMethod,
            date: nowText(),
            day: todayKey(),
          });
          persistLocal();
        }
        showToast('تم تسجيل المصروف', 'success');
        go('cashbox');
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
    document.getElementById('cancelExpBtn').onclick = () => go('cashbox');
  }

  function renderTank(root) {
    root.innerHTML = `
      <h2 class="page-title">إدارة الخزان</h2>
      <div class="kpi-card" style="margin-bottom:14px">
        <div class="kpi-label">آخر قراءة مسجلة</div>
        <div class="kpi-value gold" style="font-size:28px">${escapeHtml(data.tank)} طن</div>
      </div>
      <div class="note">تُدخل قراءة الخزان يدوياً حسب العداد. لا يتم خصم الغاز تلقائياً عند التعبئة.</div>
      <button type="button" class="btn btn-gold" id="btnTankEdit">＋ تسجيل قراءة جديدة</button>

      <h3 class="section-title">سجل قراءات العداد</h3>
      ${
        data.tankReadings.length === 0
          ? '<div class="empty-state">لا توجد قراءات مسجلة بعد.</div>'
          : data.tankReadings
              .map(
                (r) => `<div class="card">
                  <div style="display:flex;justify-content:space-between;align-items:center">
                    <strong style="font-size:19px;color:var(--brand)">${escapeHtml(r.amount)} طن</strong>
                    ${isAdmin() ? `<button type="button" class="btn-sm danger" data-del-reading="${escapeHtml(r.id)}">حذف</button>` : ''}
                  </div>
                  <div class="inv-meta">${escapeHtml(r.date)}</div>
                </div>`
              )
              .join('')
      }
    `;
    document.getElementById('btnTankEdit').onclick = () => go('tankEdit');
    root.querySelectorAll('[data-del-reading]').forEach((b) => {
      b.onclick = () => {
        const r = data.tankReadings.find((x) => String(x.id) === b.dataset.delReading);
        if (!r) return;
        openModal('تأكيد الحذف', `هل تريد حذف القراءة ${escapeHtml(r.amount)} طن؟`, [
          { label: 'إلغاء', className: 'btn-outline' },
          {
            label: 'حذف',
            className: 'btn-danger',
            onClick: async () => {
              try {
                if (serverMode) {
                  await api('DELETE', `/api/tank-readings/${encodeURIComponent(r.id)}`);
                  await refreshServerBootstrap();
                } else {
                  data.tankReadings = data.tankReadings.filter((x) => x.id !== r.id);
                  data.tank = data.tankReadings.length > 0 ? String(data.tankReadings[0].amount) : '0';
                  persistLocal();
                }
                showToast('تم حذف القراءة');
                render();
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
          },
        ]);
      };
    });
  }

  function renderTankEdit(root) {
    root.innerHTML = `
      <h2 class="page-title">تسجيل قراءة الخزان</h2>
      <div class="kpi-card" style="margin-bottom:14px">
        <div class="kpi-label">القراءة السابقة</div>
        <div class="kpi-value brand">${escapeHtml(data.tank)} طن</div>
      </div>
      <div class="card">
        <label class="field-label" for="tankInp">القراءة الجديدة بالطن</label>
        <input class="input-wide" id="tankInp" inputmode="decimal" placeholder="مثلاً 72.5" value="${escapeHtml(ui.tankInput)}" />
      </div>
      <div class="btn-stack">
        <button type="button" class="btn btn-gold" id="saveTankBtn">حفظ قراءة العداد</button>
        <button type="button" class="btn btn-outline" id="cancelTankBtn">إلغاء</button>
      </div>
    `;
    const inp = document.getElementById('tankInp');
    inp.oninput = () => {
      ui.tankInput = sanitizeDecimal(inp.value);
      inp.value = ui.tankInput;
    };
    document.getElementById('saveTankBtn').onclick = async () => {
      const val = parseStrictNonNegative(ui.tankInput, false);
      if (val === null) return showToast('أدخل قراءة صحيحة للخزان', 'error');
      const rounded = roundMoney(val);
      try {
        if (serverMode) {
          await api('POST', '/api/tank-readings', { amount: rounded });
          await refreshServerBootstrap();
        } else {
          data.tank = String(rounded);
          data.tankReadings.unshift({ id: makeId(), amount: rounded, date: nowText(), day: todayKey() });
          persistLocal();
        }
        showToast('تم حفظ قراءة العداد', 'success');
        go('tank');
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
    document.getElementById('cancelTankBtn').onclick = () => go('tank');
  }

  function renderMerchants(root) {
    const q = ui.merchantSearch.trim().toLowerCase();
    const filtered = q
      ? data.merchants.filter((m) => m.name.toLowerCase().includes(q) || (m.phone || '').includes(q))
      : data.merchants;

    root.innerHTML = `
      <h2 class="page-title">حسابات التجار</h2>
      <button type="button" class="btn btn-gold" id="btnAddM" style="margin-bottom:12px">＋ إضافة تاجر جديد</button>
      ${data.merchants.length > 0 ? `<input class="input-wide" id="merchantSearchInp" placeholder="بحث باسم التاجر أو الهاتف..." value="${escapeHtml(ui.merchantSearch)}" />` : ''}
      ${
        filtered.length === 0
          ? '<div class="empty-state">لا يوجد تجار مطابقون.</div>'
          : filtered
              .map((m) => {
                const bal = merchantBalance(m.id);
                return `<div class="card clickable" data-open-m="${escapeHtml(m.id)}">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
                    <div>
                      <strong style="font-size:16px">${escapeHtml(m.name)}</strong>
                      ${m.phone ? `<div class="inv-meta" style="margin-top:2px">${escapeHtml(m.phone)}</div>` : ''}
                    </div>
                    <div style="font-size:18px;font-weight:800;color:${bal > 0 ? 'var(--danger)' : 'var(--success)'}">${money(bal)}</div>
                  </div>
                  <span class="link-text">فتح الحساب ←</span>
                </div>`;
              })
              .join('')
      }
    `;
    document.getElementById('btnAddM').onclick = () => go('addMerchant');
    const srch = document.getElementById('merchantSearchInp');
    if (srch) {
      srch.oninput = () => {
        ui.merchantSearch = srch.value;
        render();
        const again = document.getElementById('merchantSearchInp');
        if (again) {
          again.focus();
          again.setSelectionRange(again.value.length, again.value.length);
        }
      };
    }
    root.querySelectorAll('[data-open-m]').forEach((el) => {
      el.onclick = () => {
        const m = data.merchants.find((x) => String(x.id) === el.dataset.openM);
        if (!m) return;
        ui.detailMerchantId = m.id;
        ui.merchantEdits = [...m.prices];
        ui.paymentCash = '';
        ui.paymentVisa = '';
        go('merchantDetail');
      };
    });
  }

  function renderAddMerchant(root) {
    root.innerHTML = `
      <h2 class="page-title">إضافة تاجر جديد</h2>
      <div class="card">
        <label class="field-label" for="mName">اسم التاجر</label>
        <input class="input-wide" id="mName" placeholder="الاسم الكامل" value="${escapeHtml(ui.newName)}" />
        <label class="field-label" for="mPhone">رقم الهاتف</label>
        <input class="input-wide" id="mPhone" inputmode="tel" placeholder="059..." value="${escapeHtml(ui.newPhone)}" />
      </div>
      <div class="btn-stack">
        <button type="button" class="btn btn-gold" id="saveMBtn">حفظ التاجر</button>
        <button type="button" class="btn btn-outline" id="cancelMBtn">إلغاء</button>
      </div>
    `;
    const nInp = document.getElementById('mName');
    const pInp = document.getElementById('mPhone');
    nInp.oninput = () => (ui.newName = nInp.value);
    pInp.oninput = () => (ui.newPhone = pInp.value);
    document.getElementById('saveMBtn').onclick = async () => {
      const name = ui.newName.trim();
      if (!name) return showToast('اكتب اسم التاجر', 'error');
      try {
        if (serverMode) {
          await api('POST', '/api/merchants', { name, phone: ui.newPhone.trim() });
          await refreshServerBootstrap();
        } else {
          if (data.merchants.some((m) => m.name.trim().toLowerCase() === name.toLowerCase())) {
            return showToast('يوجد تاجر مسجل بنفس الاسم', 'error');
          }
          data.merchants.push({ id: makeId(), name, phone: ui.newPhone.trim(), prices: [...data.wholesale] });
          persistLocal();
        }
        showToast('تمت إضافة التاجر', 'success');
        go('merchants');
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
    document.getElementById('cancelMBtn').onclick = () => go('merchants');
  }

  function renderMerchantDetail(root) {
    const m = data.merchants.find((x) => x.id === ui.detailMerchantId);
    if (!m) return go('merchants');
    const bal = merchantBalance(m.id);
    const mSales = data.sales.filter((s) => s.merchantId === m.id);
    const mPays = data.payments.filter((p) => p.merchantId === m.id);

    root.innerHTML = `
      <h2 class="page-title">حساب ${escapeHtml(m.name)}</h2>
      <div class="kpi-card" style="margin-bottom:14px">
        <div class="kpi-label">الرصيد المستحق</div>
        <div class="kpi-value ${bal > 0 ? 'danger' : ''}" style="font-size:26px">${money(bal)}</div>
      </div>

      <h3 class="section-title">تسجيل دفعة من التاجر</h3>
      <div class="card">
        <div class="btn-row" style="margin-top:0;margin-bottom:10px">
          <button type="button" class="btn-sm brand" id="payFullCash">كامل الدين نقداً</button>
          <button type="button" class="btn-sm gold" id="payFullVisa">كامل الدين فيزا</button>
        </div>
        <label class="field-label" for="pCash">المبلغ نقداً (₪)</label>
        <input class="input-wide" id="pCash" inputmode="decimal" placeholder="0.00" value="${escapeHtml(ui.paymentCash)}" />
        <label class="field-label" for="pVisa">المبلغ فيزا (₪)</label>
        <input class="input-wide" id="pVisa" inputmode="decimal" placeholder="0.00" value="${escapeHtml(ui.paymentVisa)}" />
        <div class="summary-row"><span>مجموع الدفعة</span><strong id="pTotal" style="color:var(--success)">${money(num(ui.paymentCash) + num(ui.paymentVisa))}</strong></div>
        <button type="button" class="btn btn-gold" id="savePayBtn" style="margin-top:10px">تسجيل الدفعة</button>
      </div>

      <h3 class="section-title">أسعار التاجر الخاصة</h3>
      ${SIZES.map(
        (s, i) => `<div class="size-row">
          <div class="size-name">${escapeHtml(s)}</div>
          <input class="input-num wide" inputmode="decimal" data-mp="${i}" ${isAdmin() ? '' : 'disabled'} value="${escapeHtml(ui.merchantEdits[i] ?? '')}" />
        </div>`
      ).join('')}
      ${isAdmin() ? '<button type="button" class="btn btn-primary" id="saveMPBtn">حفظ أسعار التاجر</button>' : ''}

      <h3 class="section-title">فواتير التاجر (${escapeHtml(mSales.length)})</h3>
      ${mSales.length === 0 ? '<div class="empty-state">لا توجد فواتير لهذا التاجر.</div>' : mSales.map(invoiceCardHtml).join('')}

      <h3 class="section-title">الدفعات المسجلة (${escapeHtml(mPays.length)})</h3>
      ${
        mPays.length === 0
          ? '<div class="empty-state">لا توجد دفعات مسجلة.</div>'
          : mPays
              .map(
                (p) => `<div class="card">
                  <div style="display:flex;justify-content:space-between;align-items:center">
                    <strong style="color:var(--success);font-size:18px">${money(p.amount)}</strong>
                    ${isAdmin() ? `<button type="button" class="btn-sm danger" data-del-pay="${escapeHtml(p.id)}">حذف</button>` : ''}
                  </div>
                  <div class="inv-meta">نقد: ${money(p.cashAmount)} &nbsp;|&nbsp; فيزا: ${money(p.visaAmount)} &nbsp;|&nbsp; ${escapeHtml(p.date)}</div>
                </div>`
              )
              .join('')
      }

      <div class="btn-stack" style="margin-top:18px">
        ${isAdmin() ? '<button type="button" class="btn btn-danger" id="delMBtn">حذف التاجر</button>' : ''}
        <button type="button" class="btn btn-outline" id="backMBtn">رجوع للتجار</button>
      </div>
    `;

    const pCash = document.getElementById('pCash');
    const pVisa = document.getElementById('pVisa');
    const syncPay = () => {
      document.getElementById('pTotal').textContent = money(num(ui.paymentCash) + num(ui.paymentVisa));
    };
    pCash.oninput = () => {
      ui.paymentCash = sanitizeDecimal(pCash.value);
      pCash.value = ui.paymentCash;
      syncPay();
    };
    pVisa.oninput = () => {
      ui.paymentVisa = sanitizeDecimal(pVisa.value);
      pVisa.value = ui.paymentVisa;
      syncPay();
    };
    document.getElementById('payFullCash').onclick = () => {
      ui.paymentCash = bal > 0 ? String(bal) : '';
      ui.paymentVisa = '';
      pCash.value = ui.paymentCash;
      pVisa.value = '';
      syncPay();
    };
    document.getElementById('payFullVisa').onclick = () => {
      ui.paymentVisa = bal > 0 ? String(bal) : '';
      ui.paymentCash = '';
      pVisa.value = ui.paymentVisa;
      pCash.value = '';
      syncPay();
    };
    document.getElementById('savePayBtn').onclick = async () => {
      const c = parseStrictNonNegative(ui.paymentCash, true);
      const v = parseStrictNonNegative(ui.paymentVisa, true);
      if (c === null || v === null) return showToast('تأكد من مبالغ الدفعة', 'error');
      const amt = roundMoney(c + v);
      if (amt <= 0) return showToast('أدخل مبلغاً أكبر من صفر', 'error');
      if (amt - bal > 0.009) return showToast('المبلغ أكبر من الدين المستحق', 'error');
      try {
        if (serverMode) {
          await api('POST', '/api/payments', {
            merchantId: m.id,
            cashAmount: roundMoney(c),
            visaAmount: roundMoney(v),
          });
          await refreshServerBootstrap();
        } else {
          data.payments.unshift({
            id: makeId(),
            merchantId: m.id,
            cashAmount: roundMoney(c),
            visaAmount: roundMoney(v),
            amount: amt,
            date: nowText(),
            day: todayKey(),
          });
          persistLocal();
        }
        ui.paymentCash = '';
        ui.paymentVisa = '';
        showToast('تم تسجيل الدفعة', 'success');
        render();
      } catch (err) {
        showToast(err.message, 'error');
      }
    };

    root.querySelectorAll('[data-mp]').forEach((inp) => {
      inp.oninput = () => {
        const idx = Number(inp.dataset.mp);
        ui.merchantEdits[idx] = sanitizeDecimal(inp.value);
        inp.value = ui.merchantEdits[idx];
      };
    });
    const saveMPBtn = document.getElementById('saveMPBtn');
    if (saveMPBtn) {
      saveMPBtn.onclick = async () => {
        const parsed = ui.merchantEdits.map((x) => parseStrictNonNegative(x, false));
        if (parsed.some((x) => x === null)) return showToast('تأكد من جميع الأسعار', 'error');
        try {
          if (serverMode) {
            await api('PUT', `/api/merchants/${encodeURIComponent(m.id)}/prices`, {
              prices: SIZES.map((size, i) => ({ size, price: roundMoney(parsed[i]) })),
            });
            await refreshServerBootstrap();
          } else {
            m.prices = parsed.map((x) => String(roundMoney(x)));
            ui.merchantEdits = [...m.prices];
            persistLocal();
          }
          showToast('تم حفظ أسعار التاجر', 'success');
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
    }

    bindInvoiceActions(root);
    root.querySelectorAll('[data-del-pay]').forEach((b) => {
      b.onclick = () => {
        const p = data.payments.find((x) => String(x.id) === b.dataset.delPay);
        if (!p) return;
        openModal('تأكيد الحذف', `هل تريد حذف الدفعة بقيمة ${money(p.amount)}؟`, [
          { label: 'إلغاء', className: 'btn-outline' },
          {
            label: 'حذف',
            className: 'btn-danger',
            onClick: async () => {
              try {
                if (serverMode) {
                  await api('DELETE', `/api/payments/${encodeURIComponent(p.id)}`);
                  await refreshServerBootstrap();
                } else {
                  data.payments = data.payments.filter((x) => x.id !== p.id);
                  persistLocal();
                }
                showToast('تم حذف الدفعة');
                render();
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
          },
        ]);
      };
    });

    const delMBtn = document.getElementById('delMBtn');
    if (delMBtn) {
      delMBtn.onclick = () => {
        if (mSales.length > 0 || mPays.length > 0) {
          return openModal(
            'لا يمكن الحذف',
            'هذا التاجر مرتبط بفواتير أو دفعات مسجلة. احذف السجلات المرتبطة أولاً.',
            [{ label: 'فهمت' }]
          );
        }
        openModal('تأكيد الحذف', `هل تريد حذف التاجر «${escapeHtml(m.name)}»؟`, [
          { label: 'إلغاء', className: 'btn-outline' },
          {
            label: 'حذف',
            className: 'btn-danger',
            onClick: async () => {
              try {
                if (serverMode) {
                  await api('DELETE', `/api/merchants/${encodeURIComponent(m.id)}`);
                  await refreshServerBootstrap();
                } else {
                  data.merchants = data.merchants.filter((x) => x.id !== m.id);
                  persistLocal();
                }
                showToast('تم حذف التاجر');
                go('merchants');
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
          },
        ]);
      };
    }
    document.getElementById('backMBtn').onclick = () => go('merchants');
  }

  function renderPrices(root) {
    const editable = isAdmin();
    root.innerHTML = `
      <h2 class="page-title">إدارة الأسعار</h2>
      ${!editable ? '<div class="note">تعديل الأسعار متاح لمدير المحطة فقط.</div>' : ''}
      <h3 class="section-title">أسعار المفرق</h3>
      ${SIZES.map(
        (s, i) => `<div class="size-row">
          <div class="size-name">${escapeHtml(s)}</div>
          <input class="input-num wide" inputmode="decimal" data-rp="${i}" ${editable ? '' : 'disabled'} value="${escapeHtml(ui.editRetail[i])}" />
        </div>`
      ).join('')}

      <h3 class="section-title">أسعار الجملة الافتراضية</h3>
      ${SIZES.map(
        (s, i) => `<div class="size-row">
          <div class="size-name">${escapeHtml(s)}</div>
          <input class="input-num wide" inputmode="decimal" data-wp="${i}" ${editable ? '' : 'disabled'} value="${escapeHtml(ui.editWholesale[i])}" />
        </div>`
      ).join('')}

      <div class="btn-stack" style="margin-top:14px">
        ${editable ? '<button type="button" class="btn btn-gold" id="savePricesBtn">حفظ الأسعار</button>' : ''}
        <button type="button" class="btn btn-outline" id="cancelPricesBtn">رجوع</button>
      </div>
    `;
    root.querySelectorAll('[data-rp]').forEach((inp) => {
      inp.oninput = () => {
        const idx = Number(inp.dataset.rp);
        ui.editRetail[idx] = sanitizeDecimal(inp.value);
        inp.value = ui.editRetail[idx];
      };
    });
    root.querySelectorAll('[data-wp]').forEach((inp) => {
      inp.oninput = () => {
        const idx = Number(inp.dataset.wp);
        ui.editWholesale[idx] = sanitizeDecimal(inp.value);
        inp.value = ui.editWholesale[idx];
      };
    });
    const savePricesBtn = document.getElementById('savePricesBtn');
    if (savePricesBtn) {
      savePricesBtn.onclick = async () => {
        const r = ui.editRetail.map((x) => parseStrictNonNegative(x, false));
        const w = ui.editWholesale.map((x) => parseStrictNonNegative(x, false));
        if ([...r, ...w].some((x) => x === null)) return showToast('تأكد من جميع الأسعار', 'error');
        try {
          if (serverMode) {
            await api('PUT', '/api/prices', {
              prices: SIZES.map((size, i) => ({
                size,
                retailPrice: roundMoney(r[i]),
                wholesalePrice: roundMoney(w[i]),
              })),
            });
            await refreshServerBootstrap();
          } else {
            data.retail = r.map((x) => String(roundMoney(x)));
            data.wholesale = w.map((x) => String(roundMoney(x)));
            persistLocal();
          }
          showToast('تم حفظ الأسعار الجديدة', 'success');
          go('home');
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
    }
    document.getElementById('cancelPricesBtn').onclick = () => go('home');
  }

  function renderReports(root) {
    const totalSales = roundMoney(data.sales.reduce((a, s) => a + s.total, 0));
    const totalPaidAtInv = roundMoney(data.sales.reduce((a, s) => a + s.paidNow, 0));
    const allCash = roundMoney(
      data.sales.reduce((a, s) => a + s.cashPaid, 0) +
        data.payments.reduce((a, p) => a + p.cashAmount, 0)
    );
    const allVisa = roundMoney(
      data.sales.reduce((a, s) => a + s.visaPaid, 0) +
        data.payments.reduce((a, p) => a + p.visaAmount, 0)
    );
    const allExp = roundMoney(data.expenses.reduce((a, e) => a + e.amount, 0));
    const totalDebt = roundMoney(data.merchants.reduce((a, m) => a + merchantBalance(m.id), 0));
    const countAll = data.sales.reduce((sum, s) => sum + s.items.reduce((a, x) => a + x.qty, 0), 0);

    const sizeRows = SIZES.map((size) => {
      let qty = 0;
      let amt = 0;
      data.sales.forEach((s) => {
        const it = s.items.find((x) => x.name === size);
        if (it) {
          qty += it.qty;
          amt += it.total;
        }
      });
      return { size, qty, amt: roundMoney(amt) };
    });

    root.innerHTML = `
      <h2 class="page-title">تقارير المحطة</h2>
      <h3 class="section-title">التعبئات حسب الحجم</h3>
      <div class="kpi-grid">
        ${sizeRows
          .map(
            (r) => `<div class="kpi-card">
              <div class="kpi-label">${escapeHtml(r.size)} — ${escapeHtml(r.qty)} أسطوانة</div>
              <div class="kpi-value">${money(r.amt)}</div>
            </div>`
          )
          .join('')}
      </div>

      <h3 class="section-title">الملخص المالي الشامل</h3>
      <div class="kpi-grid">
        <div class="kpi-card"><div class="kpi-label">إجمالي التعبئات</div><div class="kpi-value brand">${escapeHtml(countAll)} أسطوانة</div></div>
        <div class="kpi-card"><div class="kpi-label">إجمالي الفواتير</div><div class="kpi-value">${money(totalSales)}</div></div>
        <div class="kpi-card"><div class="kpi-label">المدفوع عند الإصدار</div><div class="kpi-value">${money(totalPaidAtInv)}</div></div>
        <div class="kpi-card"><div class="kpi-label">إجمالي المقبوض نقداً</div><div class="kpi-value brand">${money(allCash)}</div></div>
        <div class="kpi-card"><div class="kpi-label">إجمالي المقبوض فيزا</div><div class="kpi-value brand">${money(allVisa)}</div></div>
        <div class="kpi-card"><div class="kpi-label">إجمالي المصروفات</div><div class="kpi-value danger">${money(allExp)}</div></div>
        <div class="kpi-card"><div class="kpi-label">الصافي الكلي</div><div class="kpi-value">${money(allCash + allVisa - allExp)}</div></div>
        <div class="kpi-card"><div class="kpi-label">ديون التجار المتبقية</div><div class="kpi-value ${totalDebt > 0 ? 'danger' : ''}">${money(totalDebt)}</div></div>
        <div class="kpi-card"><div class="kpi-label">آخر قراءة للخزان</div><div class="kpi-value gold">${escapeHtml(data.tank)} طن</div></div>
      </div>

      <div class="btn-stack" style="margin-top:12px">
        <button type="button" class="btn btn-primary" id="exportRepBtn">⬇️ تصدير نسخة احتياطية (JSON)</button>
        <button type="button" class="btn btn-outline" id="goPricesBtn">إدارة الأسعار</button>
        <button type="button" class="btn btn-outline" id="goTankBtn">إدارة الخزان</button>
      </div>
    `;
    document.getElementById('exportRepBtn').onclick = exportBackup;
    document.getElementById('goPricesBtn').onclick = () => go('prices');
    document.getElementById('goTankBtn').onclick = () => go('tank');
  }

  function render() {
    renderNav();
    const root = document.getElementById('app');
    const sub = document.getElementById('brandSub');
    const footer = document.getElementById('appFooter');

    if (serverMode) {
      sub.textContent = currentUser
        ? currentUser.stationName || 'إدارة المحطات العامة'
        : 'دخول آمن متعدد المحطات';
      footer.textContent = 'أسطوانتي © 2026 — وضع السيرفر المحمي';
      if (!currentUser) return renderLogin(root);
      if (currentUser.role === 'super_admin') return renderSuperAdmin(root);
    } else {
      sub.textContent = 'نظام إدارة محطة الغاز';
      footer.textContent = 'أسطوانتي © 2026 — الوضع المحلي (محفوظ على هذا الجهاز)';
    }

    switch (ui.page) {
      case 'sale': renderSale(root); break;
      case 'cashbox': renderCashbox(root); break;
      case 'addExpense': renderAddExpense(root); break;
      case 'tank': renderTank(root); break;
      case 'tankEdit': renderTankEdit(root); break;
      case 'merchants': renderMerchants(root); break;
      case 'addMerchant': renderAddMerchant(root); break;
      case 'merchantDetail': renderMerchantDetail(root); break;
      case 'prices': renderPrices(root); break;
      case 'reports': renderReports(root); break;
      case 'admin':
        if (serverMode && currentUser && currentUser.role === 'station_admin') renderStationAdmin(root);
        else renderHome(root);
        break;
      default: renderHome(root); break;
    }
  }

  async function boot() {
    // Auto-detect secure backend API when hosted on Express / Node server
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      if (res.ok) {
        const info = await res.json();
        if (info && info.mode === 'server') {
          serverMode = true;
        }
      }
    } catch {
      serverMode = false;
    }

    if (serverMode) {
      try {
        const me = await api('GET', '/api/auth/me');
        currentUser = me.user;
        if (currentUser.role === 'super_admin') {
          await refreshAdminView();
          ui.page = 'superAdmin';
        } else {
          await refreshServerBootstrap();
          ui.page = 'home';
        }
      } catch {
        currentUser = null;
      }
    } else {
      loadLocalData();
    }

    render();

    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').catch(() => {});
      });
    }
  }

  boot();
})();
