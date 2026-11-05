const loginPanel = document.querySelector('#login-panel');
const dashboardPanel = document.querySelector('#dashboard-panel');
const passwordPanel = document.querySelector('#password-panel');
const recordsPanel = document.querySelector('#records-panel');
const loginMessage = document.querySelector('#login-message');
const passwordMessage = document.querySelector('#password-message');
const recordsMessage = document.querySelector('#records-message');
const recordsBody = document.querySelector('#records-body');
const emptyRecords = document.querySelector('#empty-records');
const adjustmentsBody = document.querySelector('#adjustments-body');
const emptyAdjustments = document.querySelector('#empty-adjustments');
const adjustmentsTableWrap = document.querySelector('#adjustments-table-wrap');
const loginTabs = [...document.querySelectorAll('.login-tab')];
const rememberedMobileKey = 'milk-center-customer-mobile';
const loginMobileField = document.querySelector('#login-mobile-field');
const rememberedMobilePanel = document.querySelector('#remembered-mobile-panel');
const loginMobileInput = document.querySelector('#login-id');

function getRememberedMobile() {
    const mobile = localStorage.getItem(rememberedMobileKey);
    return mobile && /^\d{10,15}$/.test(mobile) ? mobile : '';
}

function updateRememberedMobileForm() {
    const rememberedMobile = getRememberedMobile();
    loginMobileField.hidden = Boolean(rememberedMobile);
    rememberedMobilePanel.hidden = !rememberedMobile;
    loginMobileInput.required = !rememberedMobile;
    loginMobileInput.value = rememberedMobile;
}

async function apiRequest(url, options = {}) {
    const response = await fetch(url, {
        credentials: 'same-origin',
        ...options,
        headers: {
            ...(options.body ? { 'Content-Type': 'application/json' } : {}),
            ...options.headers
        }
    });
    const isJson = response.headers.get('content-type')?.includes('application/json');
    const result = response.status === 204 || !isJson ? null : await response.json();
    if (!response.ok) {
        if (response.status === 404 && result?.error === 'API endpoint not found.') {
            throw new Error('API endpoint not found. Stop the old server and restart it from this project folder, then refresh the page.');
        }
        throw new Error(result?.error || 'The customer portal needs the Milk Center server. Start it with `npm start` and open http://localhost:3000.');
    }
    if (response.status !== 204 && !isJson) {
        throw new Error('The server returned an unexpected response. Start the Milk Center app with `npm start` and use http://localhost:3000.');
    }
    return result;
}

function selectLoginTab(selectedTab, focusTab = false) {
    for (const tab of loginTabs) {
        const selected = tab === selectedTab;
        tab.setAttribute('aria-selected', String(selected));
        tab.tabIndex = selected ? 0 : -1;
        document.querySelector(`#${tab.getAttribute('aria-controls')}`).hidden = !selected;
    }
    if (focusTab) {
        selectedTab.focus();
    }
}

function showLogin(message = '', loginType = 'customer') {
    dashboardPanel.hidden = true;
    loginPanel.hidden = false;
    const selectedTab = document.querySelector(loginType === 'admin' ? '#admin-login-tab' : '#customer-login-tab');
    selectLoginTab(selectedTab);
    document.querySelector(loginType === 'admin' ? '#admin-login-message' : '#login-message').textContent = message;
}

function formatCurrency(amount) {
    return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(amount);
}

function appendCell(row, value, header = false) {
    const cell = document.createElement(header ? 'th' : 'td');
    if (header) {
        cell.scope = 'row';
    }
    cell.textContent = value;
    row.append(cell);
}

function createReceiptCell(adjustment) {
    const cell = document.createElement('td');
    if (!adjustment.hasReceipt) {
        cell.textContent = '—';
        return cell;
    }
    const link = document.createElement('a');
    link.href = `/api/customer-adjustments/${encodeURIComponent(adjustment.id)}/receipt`;
    link.target = '_blank';
    link.rel = 'noopener';
    link.setAttribute('aria-label', window.MilkCenterLanguage.translate('View payment receipt photo'));
    const image = document.createElement('img');
    image.className = 'receipt-thumbnail';
    image.src = link.href;
    image.alt = window.MilkCenterLanguage.translate('Payment receipt photo');
    image.loading = 'lazy';
    link.append(image);
    cell.append(link);
    return cell;
}

function formatDate(dateValue) {
    const date = new Date(`${dateValue}T00:00:00`);
    return new Intl.DateTimeFormat(window.MilkCenterLanguage.current === 'hi' ? 'hi-IN' : 'en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric'
    }).format(date);
}

async function loadMilkRecords() {
    recordsMessage.textContent = 'Loading your records…';
    recordsBody.replaceChildren();
    emptyRecords.hidden = true;
    try {
        const result = await apiRequest('/api/customer/milk-records');
        document.querySelector('#summary-milk').textContent = `${result.summary.totalMilkLitres.toLocaleString('en-IN')} L`;
        document.querySelector('#summary-milk-detail').textContent = result.summary.milkDeductedLitres > 0
            ? `${result.summary.suppliedMilkLitres.toLocaleString('en-IN')} L supplied − ${result.summary.milkDeductedLitres.toLocaleString('en-IN')} L adjustment`
            : 'Total milk quantity recorded';
        document.querySelector('#summary-earned').textContent = formatCurrency(result.summary.totalEarnedRupees);
        document.querySelector('#summary-paid').textContent = formatCurrency(result.summary.totalPaidRupees);
        document.querySelector('#summary-due').textContent = formatCurrency(result.summary.amountDueRupees);

        for (const record of result.records) {
            const row = document.createElement('tr');
            appendCell(row, formatDate(record.date), true);
            appendCell(row, `${record.quantityLitres.toLocaleString('en-IN')} L`);
            appendCell(row, `${formatCurrency(record.rateRupeesPerLitre)} / L`);
            appendCell(row, formatCurrency(record.totalRupees));
            recordsBody.append(row);
        }
        recordsMessage.textContent = '';
        emptyRecords.hidden = result.records.length !== 0;

        adjustmentsBody.replaceChildren();
        for (const adjustment of result.adjustments) {
            const row = document.createElement('tr');
            appendCell(row, formatDate(adjustment.date), true);
            appendCell(row, adjustment.paymentRupees > 0 ? formatCurrency(adjustment.paymentRupees) : '—');
            appendCell(row, adjustment.milkDeductedLitres > 0 ? `${adjustment.milkDeductedLitres.toLocaleString('en-IN')} L` : '—');
            appendCell(row, adjustment.note || '—');
            row.append(createReceiptCell(adjustment));
            adjustmentsBody.append(row);
        }
        emptyAdjustments.hidden = result.adjustments.length !== 0;
        adjustmentsTableWrap.hidden = result.adjustments.length === 0;
    } catch (error) {
        recordsMessage.textContent = error.message;
    }
}

async function showCustomerDashboard(user) {
    if (user.role !== 'customer') {
        window.location.replace('admin.html');
        return;
    }

    loginPanel.hidden = true;
    dashboardPanel.hidden = false;
    document.querySelector('#customer-name').textContent = user.fullName;
    passwordPanel.hidden = !user.mustChangePassword;
    recordsPanel.hidden = user.mustChangePassword;
    if (!user.mustChangePassword) {
        await loadMilkRecords();
    }
}

document.querySelector('#login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    loginMessage.textContent = 'Signing in…';
    try {
        const loginId = getRememberedMobile() || String(form.get('loginId') || '').trim();
        const user = await apiRequest('/api/login', {
            method: 'POST',
            body: JSON.stringify({
                loginId,
                password: form.get('password')
            })
        });
        if (user.role === 'customer' && /^\d{10,15}$/.test(loginId.replace(/\D/g, ''))) {
            localStorage.setItem(rememberedMobileKey, loginId.replace(/\D/g, ''));
            updateRememberedMobileForm();
        }
        await showCustomerDashboard(user);
    } catch (error) {
        loginMessage.textContent = error.message;
    }
});

document.querySelector('#change-mobile-account').addEventListener('click', () => {
    localStorage.removeItem(rememberedMobileKey);
    loginMobileInput.value = '';
    updateRememberedMobileForm();
    loginMobileInput.focus();
});

document.querySelector('#admin-login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const adminMessage = document.querySelector('#admin-login-message');
    adminMessage.textContent = 'Signing in…';
    try {
        const user = await apiRequest('/api/admin/login', {
            method: 'POST',
            body: JSON.stringify({ password: form.get('password') })
        });
        if (user.role !== 'admin') {
            throw new Error('This account does not have administrator access.');
        }
        window.location.replace('admin.html');
    } catch (error) {
        adminMessage.textContent = error.message;
    }
});

for (const [index, tab] of loginTabs.entries()) {
    tab.addEventListener('click', () => selectLoginTab(tab));
    tab.addEventListener('keydown', (event) => {
        let nextIndex;
        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
            nextIndex = (index + 1) % loginTabs.length;
        } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
            nextIndex = (index - 1 + loginTabs.length) % loginTabs.length;
        } else if (event.key === 'Home') {
            nextIndex = 0;
        } else if (event.key === 'End') {
            nextIndex = loginTabs.length - 1;
        } else {
            return;
        }
        event.preventDefault();
        selectLoginTab(loginTabs[nextIndex], true);
    });
}

document.querySelector('#password-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const passwordForm = event.currentTarget;
    const form = new FormData(passwordForm);
    passwordMessage.textContent = 'Updating your password…';
    try {
        await apiRequest('/api/change-password', {
            method: 'POST',
            body: JSON.stringify({
                currentPassword: form.get('currentPassword'),
                newPassword: form.get('newPassword')
            })
        });
        passwordPanel.hidden = true;
        recordsPanel.hidden = false;
        passwordForm.reset();
        await loadMilkRecords();
    } catch (error) {
        passwordMessage.textContent = error.message;
    }
});

document.querySelector('#logout-button').addEventListener('click', async () => {
    try {
        await apiRequest('/api/logout', { method: 'POST' });
        showLogin('You have signed out.');
    } catch (error) {
        recordsMessage.textContent = error.message;
    }
});

document.querySelector('#refresh-button').addEventListener('click', loadMilkRecords);
document.addEventListener('milk-center-language-change', () => {
    if (!recordsPanel.hidden) {
        loadMilkRecords();
    }
});

async function startAccountPage() {
    try {
        const user = await apiRequest('/api/me');
        if (user.role === 'admin') {
            window.location.replace('admin.html');
            return;
        }
        await showCustomerDashboard(user);
    } catch (error) {
        const loginType = window.location.hash === '#admin' ? 'admin' : 'customer';
        showLogin(error.message === 'Please sign in to continue.' ? '' : error.message, loginType);
    }
}

startAccountPage();
updateRememberedMobileForm();
