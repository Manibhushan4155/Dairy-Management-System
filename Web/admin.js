const adminPanel = document.querySelector('#admin-panel');
const customerMessage = document.querySelector('#customer-message');
const recordMessage = document.querySelector('#record-message');
const customerListMessage = document.querySelector('#customer-list-message');
const customerSelect = document.querySelector('#record-customer');
const adjustmentCustomerSelect = document.querySelector('#adjustment-customer');
const historyCustomerSelect = document.querySelector('#history-customer');
const rateInput = document.querySelector('#record-rate');
const rateHint = document.querySelector('#rate-hint');
const customerRates = new Map();
const customersById = new Map();
let allCustomers = [];
let activeHistoryCustomerId = '';
let currentHistory = null;

for (const phoneInput of [
    document.querySelector('#customer-phone'),
    document.querySelector('#edit-customer-phone')
]) {
    phoneInput.addEventListener('invalid', (event) => {
        event.preventDefault();
        const message = 'Enter a mobile number with exactly 10 digits.';
        window.alert(window.MilkCenterLanguage?.translate(message) || message);
        phoneInput.focus();
    });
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
        const error = new Error(result?.error || 'The admin portal needs the Milk Center server. Start it with `npm start` and open http://localhost:3000.');
        error.possibleDuplicate = Boolean(result?.possibleDuplicate);
        throw error;
    }
    if (response.status !== 204 && !isJson) {
        throw new Error('The server returned an unexpected response. Start the Milk Center app with `npm start` and use http://localhost:3000.');
    }
    return result;
}

function appendCell(row, value, header = false) {
    const cell = document.createElement(header ? 'th' : 'td');
    if (header) {
        cell.scope = 'row';
    }
    cell.textContent = value || '—';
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
    link.setAttribute('aria-label', translate('View payment receipt photo'));
    const image = document.createElement('img');
    image.className = 'receipt-thumbnail';
    image.src = link.href;
    image.alt = translate('Payment receipt photo');
    image.loading = 'lazy';
    link.append(image);
    cell.append(link);
    return cell;
}

async function loadCustomers() {
    customerListMessage.textContent = 'Loading customer list…';
    const customersBody = document.querySelector('#customers-body');
    const emptyCustomers = document.querySelector('#empty-customers');
    const selectedRecordCustomer = customerSelect.value;
    const selectedAdjustmentCustomer = adjustmentCustomerSelect.value;
    customersBody.replaceChildren();
    customerSelect.replaceChildren(new Option('Select a customer', ''));
    adjustmentCustomerSelect.replaceChildren(new Option('Select a customer', ''));

    try {
        const customers = await apiRequest('/api/admin/customers');
        allCustomers = customers;
        customerRates.clear();
        customersById.clear();
        historyCustomerSelect.replaceChildren(new Option('Select a customer', ''));
        for (const customer of customers) {
            customersById.set(String(customer.id), customer);
            customerRates.set(String(customer.id), customer.last_rate_rupees_per_litre);
            const option = document.createElement('option');
            option.value = customer.id;
            option.textContent = `${customer.full_name} (${customer.phone})`;
            customerSelect.append(option);
            adjustmentCustomerSelect.append(option.cloneNode(true));
            historyCustomerSelect.append(option.cloneNode(true));

            const row = document.createElement('tr');
            appendCell(row, customer.full_name, true);
            appendCell(row, customer.phone);
            appendCell(row, customer.village);
            appendCell(row, customer.email);
            appendCell(row, formatCurrency(customer.amount_due_rupees));
            const actionCell = document.createElement('td');
            const editButton = document.createElement('button');
            editButton.type = 'button';
            editButton.className = 'portal-button portal-button-secondary customer-edit-button';
            editButton.dataset.customerId = customer.id;
            editButton.textContent = 'Edit';
            editButton.setAttribute('aria-label', `Edit ${customer.full_name}`);
            actionCell.append(editButton);
            row.append(actionCell);
            customersBody.append(row);
        }
        customerSelect.value = selectedRecordCustomer;
        adjustmentCustomerSelect.value = selectedAdjustmentCustomer;
        historyCustomerSelect.value = activeHistoryCustomerId;
        searchCustomers(
            document.querySelector('#record-customer-search'),
            customerSelect,
            document.querySelector('#record-customer-results')
        );
        searchCustomers(
            document.querySelector('#adjustment-customer-search'),
            adjustmentCustomerSelect,
            document.querySelector('#adjustment-customer-results')
        );
        customerListMessage.textContent = '';
        emptyCustomers.hidden = customers.length > 0;
    } catch (error) {
        customerListMessage.textContent = error.message;
    }
}

function searchCustomers(searchInput, select, results) {
    const searchTerm = searchInput.value.trim().toLocaleLowerCase();
    const selectedCustomerId = select.value;
    const matchingCustomers = allCustomers.filter((customer) => {
        const name = customer.full_name.toLocaleLowerCase();
        const phone = customer.phone.toLocaleLowerCase();
        const village = (customer.village || '').toLocaleLowerCase();
        return !searchTerm
            || name.startsWith(searchTerm)
            || phone.startsWith(searchTerm)
            || village.startsWith(searchTerm);
    });

    select.replaceChildren(new Option('Select a customer', ''));
    results.replaceChildren();
    for (const customer of matchingCustomers) {
        const option = new Option(`${customer.full_name} (${customer.phone})`, customer.id);
        select.add(option);

        const resultButton = document.createElement('button');
        resultButton.type = 'button';
        resultButton.className = 'customer-search-result';
        resultButton.dataset.customerId = customer.id;
        resultButton.textContent = `${customer.full_name} — ${customer.phone} — ${customer.village || ''}`;
        results.append(resultButton);
    }
    if (searchTerm && matchingCustomers.length === 0) {
        results.textContent = 'No matching customers';
        results.hidden = false;
    } else {
        results.hidden = !searchTerm;
    }
    select.value = matchingCustomers.some((customer) => String(customer.id) === selectedCustomerId)
        ? selectedCustomerId
        : '';
    if (select === customerSelect) {
        updateRateHint();
    }
}

function setupCustomerSearch(inputId, buttonId, resultsId, select) {
    const searchInput = document.querySelector(inputId);
    const searchButton = document.querySelector(buttonId);
    const results = document.querySelector(resultsId);

    searchInput.addEventListener('input', () => searchCustomers(searchInput, select, results));
    searchButton.addEventListener('click', () => {
        searchCustomers(searchInput, select, results);
        searchInput.focus();
    });
    results.addEventListener('click', (event) => {
        const resultButton = event.target.closest('.customer-search-result');
        if (!resultButton) {
            return;
        }
        const customer = customersById.get(resultButton.dataset.customerId);
        if (!customer) {
            return;
        }
        select.value = String(customer.id);
        searchInput.value = customer.full_name;
        results.hidden = true;
        if (select === customerSelect) {
            updateRateHint();
        }
    });
    searchInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
            event.preventDefault();
            const firstResult = results.querySelector('.customer-search-result');
            if (firstResult && !results.hidden) {
                firstResult.click();
            }
        }
    });
}

setupCustomerSearch('#record-customer-search', '#search-record-customer', '#record-customer-results', customerSelect);
setupCustomerSearch('#adjustment-customer-search', '#search-adjustment-customer', '#adjustment-customer-results', adjustmentCustomerSelect);

function formatCurrency(value) {
    return new Intl.NumberFormat('en-IN', {
        style: 'currency',
        currency: 'INR'
    }).format(value);
}

async function showAdminPanel(user) {
    if (user.role !== 'admin') {
        window.location.replace('account.html');
        return;
    }

    document.querySelector('#admin-auth-status').hidden = true;
    adminPanel.hidden = false;
    setDateToToday(document.querySelector('#dashboard-date'));
    await loadDashboard();
    await loadCustomers();
}

function appendTextRow(body, values) {
    const row = document.createElement('tr');
    for (const value of values) appendCell(row, String(value ?? '—'));
    body.append(row);
}

async function loadDashboard() {
    const dateInput = document.querySelector('#dashboard-date');
    const message = document.querySelector('#dashboard-message');
    message.textContent = 'Loading dashboard…';
    try {
        const data = await apiRequest(`/api/admin/dashboard?date=${encodeURIComponent(dateInput.value)}`);
        document.querySelector('#dashboard-customers').textContent = data.customerCount.toLocaleString('en-IN');
        document.querySelector('#dashboard-milk').textContent = `${data.milkLitres.toLocaleString('en-IN')} L`;
        document.querySelector('#dashboard-earned').textContent = formatCurrency(data.earnedRupees);
        document.querySelector('#dashboard-paid').textContent = formatCurrency(data.paidRupees);
        document.querySelector('#dashboard-due').textContent = formatCurrency(data.dueRupees);
        const body = document.querySelector('#dashboard-recent-body');
        body.replaceChildren();
        for (const row of data.recent) appendTextRow(body, [formatDate(row.date), `${row.customer} (${row.phone})`, `${row.quantityLitres} L`, formatCurrency(row.rateRupeesPerLitre), formatCurrency(row.totalRupees)]);
        document.querySelector('#dashboard-empty').hidden = data.recent.length > 0;
        message.textContent = '';
    } catch (error) {
        message.textContent = error.message;
    }
}

document.querySelector('#dashboard-date').addEventListener('change', loadDashboard);

document.querySelector('#customer-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const customerForm = event.currentTarget;
    const form = new FormData(customerForm);
    if (!/^\d{10}$/.test(String(form.get('phone') || '').trim())) {
        window.alert('Please enter exactly 10 digits for the customer mobile number.');
        document.querySelector('#customer-phone').focus();
        return;
    }
    customerMessage.textContent = 'Creating customer account…';
    document.querySelector('#temporary-password-panel').hidden = true;
    try {
        const customer = await apiRequest('/api/admin/customers', {
            method: 'POST',
            body: JSON.stringify({
                fullName: form.get('fullName'),
                email: form.get('email'),
                phone: form.get('phone'),
                village: form.get('village')
            })
        });

        document.querySelector('#temporary-phone').textContent = customer.phone;
        document.querySelector('#temporary-password').textContent = customer.temporaryPassword;
        document.querySelector('#temporary-email').textContent = customer.email || '';
        document.querySelector('#temporary-email-row').hidden = !customer.email;
        document.querySelector('#temporary-password-panel').hidden = false;
        customerMessage.textContent = 'Customer account created. Save the mobile-number login details below.';
        customerForm.reset();
        await loadCustomers();
        await loadDashboard();
    } catch (error) {
        customerMessage.textContent = error.message;
    }
});

document.querySelector('#copy-credentials').addEventListener('click', async () => {
    const phone = document.querySelector('#temporary-phone').textContent;
    const password = document.querySelector('#temporary-password').textContent;
    const email = document.querySelector('#temporary-email').textContent;
    const details = `Mobile login: ${phone}\nTemporary password: ${password}${email ? `\nEmail: ${email}` : ''}`;
    try {
        await navigator.clipboard.writeText(details);
        document.querySelector('#copy-message').textContent = 'Credentials copied. Share them privately.';
    } catch (error) {
        document.querySelector('#copy-message').textContent = 'Copy was blocked. Select and copy the credentials above.';
    }
});

document.querySelector('#record-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const recordForm = event.currentTarget;
    const form = new FormData(recordForm);
    recordMessage.textContent = 'Saving milk record…';
    const payload = {
        customerId: form.get('customerId'),
        date: form.get('date'),
        quantityLitres: form.get('quantityLitres'),
        rateRupeesPerLitre: form.get('rateRupeesPerLitre')
    };
    try {
        let record;
        try {
            record = await apiRequest('/api/admin/milk-records', {
            method: 'POST',
                body: JSON.stringify(payload)
            });
        } catch (error) {
            if (!error.possibleDuplicate || !window.confirm(translate(error.message))) throw error;
            record = await apiRequest('/api/admin/milk-records', {
                method: 'POST', body: JSON.stringify({ ...payload, confirmDuplicate: true })
            });
        }
        const currency = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
        const selectedCustomer = customerSelect.value;
        const customerSearch = document.querySelector('#record-customer-search');
        customerRates.set(selectedCustomer, record.rateRupeesPerLitre);
        recordMessage.textContent = `Saved: ${record.quantityLitres} L × ${currency.format(record.rateRupeesPerLitre)}${record.reusedLastRate ? ' (last saved rate)' : ''} = ${currency.format(record.totalRupees)}.`;
        recordForm.reset();
        customerSearch.value = '';
        searchCustomers(
            customerSearch,
            customerSelect,
            document.querySelector('#record-customer-results')
        );
        customerSelect.value = selectedCustomer;
        updateRateHint();
        document.querySelector('#record-date').value = new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
            .toISOString()
            .slice(0, 10);
        await loadDashboard();
    } catch (error) {
        recordMessage.textContent = error.message;
    }
});

const adjustmentReceiptInput = document.querySelector('#adjustment-receipt');
const adjustmentReceiptPreview = document.querySelector('#adjustment-receipt-preview');
let adjustmentReceiptPreviewUrl = '';

function clearAdjustmentReceiptPreview() {
    if (adjustmentReceiptPreviewUrl) {
        URL.revokeObjectURL(adjustmentReceiptPreviewUrl);
        adjustmentReceiptPreviewUrl = '';
    }
    adjustmentReceiptPreview.src = '';
    adjustmentReceiptPreview.hidden = true;
}

adjustmentReceiptInput.addEventListener('change', () => {
    clearAdjustmentReceiptPreview();
    const file = adjustmentReceiptInput.files[0];
    if (!file) {
        return;
    }
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 2 * 1024 * 1024) {
        adjustmentReceiptInput.value = '';
        document.querySelector('#adjustment-message').textContent = translate(
            'Choose one JPG, PNG or WebP photo no larger than 2 MB.'
        );
        return;
    }
    adjustmentReceiptPreviewUrl = URL.createObjectURL(file);
    adjustmentReceiptPreview.src = adjustmentReceiptPreviewUrl;
    adjustmentReceiptPreview.hidden = false;
    document.querySelector('#adjustment-message').textContent = '';
});

function readReceiptImage(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.addEventListener('load', () => resolve(reader.result));
        reader.addEventListener('error', () => reject(new Error('Could not read the selected receipt photo.')));
        reader.readAsDataURL(file);
    });
}

document.querySelector('#adjustment-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const adjustmentForm = event.currentTarget;
    const saveButton = adjustmentForm.querySelector('button[type="submit"]');
    const form = new FormData(adjustmentForm);
    const adjustmentMessage = document.querySelector('#adjustment-message');
    const selectedCustomer = adjustmentCustomerSelect.value;
    adjustmentMessage.textContent = translate('Saving payment or deduction…');
    saveButton.disabled = true;
    try {
        const receiptFile = adjustmentReceiptInput.files[0];
        const receiptImage = receiptFile ? await readReceiptImage(receiptFile) : null;
        const result = await apiRequest('/api/admin/customer-adjustments', {
            method: 'POST',
            body: JSON.stringify({
                customerId: form.get('customerId'),
                date: form.get('date'),
                paymentRupees: form.get('paymentRupees'),
                milkDeductedLitres: form.get('milkDeductedLitres'),
                note: form.get('note'),
                receiptImage
            })
        });
        const savedDetails = [];
        if (result.paymentRupees > 0) {
            savedDetails.push(`payment given ${formatCurrency(result.paymentRupees)}`);
        }
        if (result.milkDeductedLitres > 0) {
            savedDetails.push(`${result.milkDeductedLitres.toLocaleString('en-IN')} L deducted`);
        }
        adjustmentMessage.textContent = translate(`Saved ${savedDetails.join(' and ')}. Remaining balance: ${formatCurrency(result.balance.amountDueRupees)}.`);
        adjustmentForm.reset();
        clearAdjustmentReceiptPreview();
        setDateToToday(document.querySelector('#adjustment-date'));
        await loadCustomers();
        await loadDashboard();
        adjustmentCustomerSelect.value = selectedCustomer;
        if (activeHistoryCustomerId === selectedCustomer) {
            await loadCustomerHistory();
        }
    } catch (error) {
        adjustmentMessage.textContent = translate(error.message);
    } finally {
        saveButton.disabled = false;
    }
});

function translate(text) {
    return window.MilkCenterLanguage?.translate(text) || text;
}

function setDateToToday(input) {
    input.value = new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 10);
}

function formatDate(dateValue) {
    return new Intl.DateTimeFormat(window.MilkCenterLanguage?.current === 'hi' ? 'hi-IN' : 'en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric'
    }).format(new Date(`${dateValue}T00:00:00`));
}

function createHistoryAction(type, id, label) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `portal-button portal-button-secondary history-${label.toLowerCase()}`;
    button.dataset.historyType = type;
    button.dataset.historyId = id;
    button.textContent = label;
    return button;
}

async function loadCustomerHistory() {
    const customerId = historyCustomerSelect.value;
    if (!customerId) {
        document.querySelector('#customer-history-panel').hidden = true;
        document.querySelector('#history-message').textContent = translate('Choose a customer.');
        return;
    }
    activeHistoryCustomerId = customerId;
    const historyMessage = document.querySelector('#history-message');
    historyMessage.textContent = translate('Loading customer history…');
    try {
        const result = await apiRequest(`/api/admin/customers/${encodeURIComponent(customerId)}/history`);
        currentHistory = result;
        document.querySelector('#history-customer-title').textContent = result.customer.full_name;
        const milkBody = document.querySelector('#history-milk-body');
        milkBody.replaceChildren();
        for (const record of result.records) {
            const row = document.createElement('tr');
            appendCell(row, formatDate(record.date), true);
            appendCell(row, `${record.quantityLitres.toLocaleString('en-IN')} L`);
            appendCell(row, formatCurrency(record.rateRupeesPerLitre));
            appendCell(row, formatCurrency(record.totalRupees));
            const actions = document.createElement('td');
            actions.append(createHistoryAction('milk', record.id, 'Edit'));
            actions.append(createHistoryAction('delete-milk', record.id, 'Delete'));
            row.append(actions);
            milkBody.append(row);
        }
        document.querySelector('#empty-history-milk').hidden = result.records.length > 0;

        const adjustmentBody = document.querySelector('#history-adjustment-body');
        adjustmentBody.replaceChildren();
        for (const adjustment of result.adjustments) {
            const row = document.createElement('tr');
            appendCell(row, formatDate(adjustment.date), true);
            appendCell(row, formatCurrency(adjustment.paymentRupees));
            appendCell(row, `${adjustment.milkDeductedLitres.toLocaleString('en-IN')} L`);
            appendCell(row, adjustment.note);
            row.append(createReceiptCell(adjustment));
            const actions = document.createElement('td');
            actions.append(createHistoryAction('adjustment', adjustment.id, 'Edit'));
            actions.append(createHistoryAction('delete-adjustment', adjustment.id, 'Delete'));
            row.append(actions);
            adjustmentBody.append(row);
        }
        document.querySelector('#empty-history-adjustments').hidden = result.adjustments.length > 0;
        document.querySelector('#customer-history-panel').hidden = false;
        historyMessage.textContent = '';
    } catch (error) {
        historyMessage.textContent = translate(error.message);
    }
}

document.querySelector('#load-customer-history').addEventListener('click', loadCustomerHistory);

document.querySelector('#customer-history-panel').addEventListener('click', async (event) => {
    const button = event.target.closest('[data-history-type]');
    if (!button) {
        return;
    }
    const type = button.dataset.historyType;
    const id = button.dataset.historyId;
    if (type === 'delete-milk' || type === 'delete-adjustment') {
        if (!window.confirm(translate('Delete this history entry? This cannot be undone.') + ' / यह हिस्ट्री एंट्री हमेशा के लिए मिट जाएगी।')) {
            return;
        }
        const resource = type === 'delete-milk' ? 'milk-records' : 'customer-adjustments';
        try {
            await apiRequest(`/api/admin/${resource}/${encodeURIComponent(id)}`, { method: 'DELETE' });
            await loadCustomerHistory();
            await loadCustomers();
            await loadDashboard();
            document.querySelector('#history-message').textContent = translate('History entry deleted.');
        } catch (error) {
            document.querySelector('#history-message').textContent = translate(error.message);
        }
        return;
    }

    const historyDialog = document.querySelector('#history-edit-dialog');
    const editType = document.querySelector('#history-edit-type');
    const row = button.closest('tr');
    editType.value = type;
    document.querySelector('#history-edit-id').value = id;
    document.querySelector('#history-edit-message').textContent = '';
    const entry = row;
    const values = type === 'milk'
        ? currentHistory?.records.find((record) => String(record.id) === id)
        : currentHistory?.adjustments.find((adjustment) => String(adjustment.id) === id);
    if (!entry || !values) {
        document.querySelector('#history-message').textContent = translate('History entry is no longer available. Refresh and try again.');
        return;
    }
    document.querySelector('#history-edit-date').value = values.date;
    document.querySelector('#history-edit-milk-fields').hidden = type !== 'milk';
    document.querySelector('#history-edit-adjustment-fields').hidden = type !== 'adjustment';
    document.querySelector('#history-edit-quantity').required = type === 'milk';
    document.querySelector('#history-edit-rate').required = type === 'milk';
    document.querySelector('#history-edit-payment').required = type === 'adjustment';
    document.querySelector('#history-edit-deduction').required = type === 'adjustment';
    document.querySelector('#history-edit-note').required = type === 'adjustment';
    if (type === 'milk') {
        document.querySelector('#history-edit-quantity').value = values.quantityLitres;
        document.querySelector('#history-edit-rate').value = values.rateRupeesPerLitre;
    } else {
        document.querySelector('#history-edit-payment').value = values.paymentRupees;
        document.querySelector('#history-edit-deduction').value = values.milkDeductedLitres;
        document.querySelector('#history-edit-note').value = values.note;
    }
    document.querySelector('#history-edit-heading').textContent = translate(type === 'milk' ? 'Edit milk entry' : 'Edit payment or deduction');
    historyDialog.showModal();
});

document.querySelector('#close-history-edit').addEventListener('click', () => {
    document.querySelector('#history-edit-dialog').close();
});

document.querySelector('#history-edit-dialog').addEventListener('click', (event) => {
    if (event.target === event.currentTarget) {
        event.currentTarget.close();
    }
});

document.querySelector('#history-edit-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const type = document.querySelector('#history-edit-type').value;
    const id = document.querySelector('#history-edit-id').value;
    const message = document.querySelector('#history-edit-message');
    const submit = event.currentTarget.querySelector('button[type="submit"]');
    const body = type === 'milk'
        ? {
            date: document.querySelector('#history-edit-date').value,
            quantityLitres: document.querySelector('#history-edit-quantity').value,
            rateRupeesPerLitre: document.querySelector('#history-edit-rate').value
        }
        : {
            date: document.querySelector('#history-edit-date').value,
            paymentRupees: document.querySelector('#history-edit-payment').value,
            milkDeductedLitres: document.querySelector('#history-edit-deduction').value,
            note: document.querySelector('#history-edit-note').value
        };
    submit.disabled = true;
    message.textContent = translate('Saving correction…');
    try {
        await apiRequest(`/api/admin/${type === 'milk' ? 'milk-records' : 'customer-adjustments'}/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            body: JSON.stringify(body)
        });
        document.querySelector('#history-edit-dialog').close();
        await loadCustomerHistory();
        await loadCustomers();
        await loadDashboard();
        document.querySelector('#history-message').textContent = translate('History entry updated.');
    } catch (error) {
        message.textContent = translate(error.message);
    } finally {
        submit.disabled = false;
    }
});

document.querySelector('#delete-customer-history').addEventListener('click', async () => {
    const customerId = historyCustomerSelect.value;
    const customer = customersById.get(String(customerId));
    if (!customer || !window.confirm(
        `Delete all milk and payment history for ${customer.full_name}? This cannot be undone.\n\nक्या ${customer.full_name} की दूध और भुगतान की पूरी हिस्ट्री हमेशा के लिए मिटानी है?`
    )) {
        return;
    }
    try {
        const result = await apiRequest(`/api/admin/customers/${encodeURIComponent(customerId)}/history`, {
            method: 'DELETE'
        });
        await loadCustomerHistory();
        await loadCustomers();
        await loadDashboard();
        document.querySelector('#history-message').textContent = translate(`Deleted ${result.milkRecords} milk entries and ${result.adjustments} payment/deduction entries.`);
    } catch (error) {
        document.querySelector('#history-message').textContent = translate(error.message);
    }
});

async function downloadRecords(fromDate, toDate, button) {
    const message = document.querySelector('#export-message');
    const params = new URLSearchParams();
    if (fromDate) params.set('from', fromDate);
    if (toDate) params.set('to', toDate);
    button.disabled = true;
    message.textContent = translate('Preparing Excel-compatible file…');
    try {
        const response = await fetch(`/api/admin/export.csv?${params}`, { credentials: 'same-origin' });
        if (!response.ok) {
            const result = await response.json().catch(() => null);
            throw new Error(result?.error || 'Could not export records.');
        }
        const blob = await response.blob();
        const contentDisposition = response.headers.get('content-disposition') || '';
        const filename = contentDisposition.match(/filename="([^"]+)"/)?.[1] || 'milk-center-records.csv';
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = filename;
        link.click();
        URL.revokeObjectURL(link.href);
        message.textContent = translate('Excel-compatible records downloaded.');
    } catch (error) {
        message.textContent = translate(error.message);
    } finally {
        button.disabled = false;
    }
}

document.querySelector('#export-daily-records').addEventListener('click', (event) => {
    const date = document.querySelector('#export-date').value;
    if (!date) {
        document.querySelector('#export-message').textContent = translate('Select a date to export.');
        return;
    }
    downloadRecords(date, date, event.currentTarget);
});

document.querySelector('#export-latest-records').addEventListener('click', (event) => {
    downloadWorkbook(event.currentTarget);
});

async function downloadWorkbook(button) {
    const message = document.querySelector('#export-message');
    button.disabled = true;
    message.textContent = translate('Choose your existing workbook to update it.');
    try {
        let fileHandle = null;
        if (window.showSaveFilePicker) {
            try {
                fileHandle = await window.showSaveFilePicker({
                    suggestedName: 'All Details of CR.xlsx',
                    types: [{
                        description: 'Excel workbook',
                        accept: {
                            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx']
                        }
                    }]
                });
            } catch (error) {
                if (error.name === 'AbortError') {
                    message.textContent = '';
                    return;
                }
                throw error;
            }
        }
        const response = await fetch('/api/admin/export.xlsx', { credentials: 'same-origin' });
        if (!response.ok) {
            const result = await response.json().catch(() => null);
            throw new Error(result?.error || 'Could not export records.');
        }
        const blob = await response.blob();
        if (fileHandle) {
            const writable = await fileHandle.createWritable();
            await writable.write(blob);
            await writable.close();
            message.textContent = translate('Existing Excel workbook updated.');
        } else {
            const link = document.createElement('a');
            link.href = URL.createObjectURL(blob);
            link.download = 'All Details of CR.xlsx';
            link.click();
            URL.revokeObjectURL(link.href);
            message.textContent = translate('Latest Excel workbook downloaded.');
        }
    } catch (error) {
        message.textContent = translate(error.message);
    } finally {
        button.disabled = false;
    }
}

document.querySelector('#export-range-records').addEventListener('click', (event) => {
    downloadRecords(
        document.querySelector('#export-from-date').value,
        document.querySelector('#export-to-date').value,
        event.currentTarget
    );
});

async function loadPrintableReport() {
    const message = document.querySelector('#report-message');
    const button = document.querySelector('#load-report');
    button.disabled = true;
    message.textContent = 'Preparing report…';
    try {
        const from = document.querySelector('#report-from-date').value;
        const to = document.querySelector('#report-to-date').value;
        const params = new URLSearchParams();
        if (from) params.set('from', from);
        if (to) params.set('to', to);
        const report = await apiRequest(`/api/admin/report?${params}`);
        const period = from || to ? `${from ? formatDate(from) : 'Beginning'} – ${to ? formatDate(to) : 'Today'}` : 'All dates';
        document.querySelector('#report-period').textContent = `${period} · Prepared ${new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date())}`;
        const summary = document.querySelector('#report-summary');
        summary.replaceChildren();
        for (const [label, value] of [
            ['Milk supplied', `${report.summary.milkLitres.toLocaleString('en-IN')} L`],
            ['Milk value', formatCurrency(report.summary.earnedRupees)],
            ['Payments received', formatCurrency(report.summary.paymentsRupees)],
            ['Milk deducted', `${report.summary.deductionsLitres.toLocaleString('en-IN')} L`]
        ]) {
            const item = document.createElement('div');
            const title = document.createElement('span'); title.textContent = label;
            const amount = document.createElement('strong'); amount.textContent = value;
            item.append(title, amount); summary.append(item);
        }
        const milkBody = document.querySelector('#report-milk-body'); milkBody.replaceChildren();
        for (const row of report.milk) appendTextRow(milkBody, [formatDate(row.date), row.customer, row.phone, `${row.quantityLitres} L`, formatCurrency(row.rateRupeesPerLitre), formatCurrency(row.totalRupees)]);
        const paymentBody = document.querySelector('#report-payment-body'); paymentBody.replaceChildren();
        for (const row of report.payments) appendTextRow(paymentBody, [formatDate(row.date), row.customer, row.phone, formatCurrency(row.paymentRupees), `${row.milkDeductedLitres} L`, row.note]);
        document.querySelector('#printable-report').hidden = false;
        document.querySelector('#print-report').disabled = false;
        message.textContent = `Report ready: ${report.milk.length} milk entries and ${report.payments.length} payments/deductions.`;
    } catch (error) {
        message.textContent = error.message;
    } finally {
        button.disabled = false;
    }
}

document.querySelector('#load-report').addEventListener('click', loadPrintableReport);
document.querySelector('#print-report').addEventListener('click', () => window.print());

document.querySelector('#download-backup').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const message = document.querySelector('#backup-message');
    button.disabled = true;
    message.textContent = 'Preparing a full private backup…';
    try {
        const response = await fetch('/api/admin/backup', { credentials: 'same-origin' });
        if (!response.ok) throw new Error((await response.json().catch(() => null))?.error || 'Could not download backup.');
        const blob = await response.blob();
        const link = document.createElement('a'); link.href = URL.createObjectURL(blob);
        link.download = `milk-center-backup-${new Date().toISOString().slice(0, 10)}.json`;
        link.click(); URL.revokeObjectURL(link.href);
        message.textContent = 'Backup downloaded. Keep this file private; it contains account and transaction data.';
    } catch (error) { message.textContent = error.message; }
    finally { button.disabled = false; }
});

const restoreInput = document.querySelector('#restore-backup');
const restoreButton = document.querySelector('#restore-backup-button');
restoreInput.addEventListener('change', () => {
    const file = restoreInput.files[0];
    restoreButton.disabled = !file || file.size > 95 * 1024 * 1024;
    if (file?.size > 95 * 1024 * 1024) {
        document.querySelector('#backup-message').textContent = 'Backup file must be smaller than 95 MB.';
    }
});
restoreButton.addEventListener('click', async () => {
    const file = restoreInput.files[0];
    if (!file) return;
    const approved = window.confirm('Restore this backup? It will replace the current customers and all transaction history. A safety copy of the current data will be saved automatically.');
    if (!approved) return;
    restoreButton.disabled = true;
    const message = document.querySelector('#backup-message');
    message.textContent = 'Restoring backup…';
    try {
        const backup = JSON.parse(await file.text());
        const result = await apiRequest('/api/admin/restore', { method: 'POST', body: JSON.stringify(backup) });
        message.textContent = `Backup restored (${result.customers} customers). Sign in again to continue.${result.spreadsheetWarning ? ` ${result.spreadsheetWarning}` : ''}`;
        window.setTimeout(() => window.location.replace('account.html#admin'), 1400);
    } catch (error) {
        message.textContent = error instanceof SyntaxError ? 'The selected file is not valid JSON.' : error.message;
        restoreButton.disabled = false;
    }
});

const editDialog = document.querySelector('#customer-edit-dialog');
const editMessage = document.querySelector('#edit-customer-message');
document.querySelector('#customers-body').addEventListener('click', (event) => {
    const editButton = event.target.closest('.customer-edit-button');
    if (!editButton) {
        return;
    }
    const customer = customersById.get(editButton.dataset.customerId);
    if (!customer) {
        customerListMessage.textContent = 'Customer details are no longer available. Refresh the list and try again.';
        return;
    }
    document.querySelector('#edit-customer-id').value = customer.id;
    document.querySelector('#edit-customer-name').value = customer.full_name;
    document.querySelector('#edit-customer-phone').value = customer.phone;
    document.querySelector('#edit-customer-village').value = customer.village || '';
    document.querySelector('#edit-customer-email').value = customer.email || '';
    editMessage.textContent = '';
    editDialog.showModal();
});

document.querySelector('#close-edit-dialog').addEventListener('click', () => editDialog.close());

editDialog.addEventListener('click', (event) => {
    if (event.target === editDialog) {
        editDialog.close();
    }
});

document.querySelector('#customer-edit-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const editForm = event.currentTarget;
    const saveButton = editForm.querySelector('button[type="submit"]');
    const form = new FormData(editForm);
    const customerId = form.get('customerId');
    if (!/^\d{10}$/.test(String(form.get('phone') || '').trim())) {
        window.alert('Please enter exactly 10 digits for the customer mobile number.');
        document.querySelector('#edit-customer-phone').focus();
        return;
    }
    editMessage.textContent = 'Saving customer changes…';
    saveButton.disabled = true;
    try {
        const result = await apiRequest(`/api/admin/customers/${encodeURIComponent(customerId)}`, {
            method: 'PATCH',
            body: JSON.stringify({
                fullName: form.get('fullName'),
                phone: form.get('phone'),
                email: form.get('email'),
                village: form.get('village')
            })
        });
        editMessage.textContent = result.phoneChanged
            ? `Customer updated. Their mobile number is now the temporary password: ${result.temporaryPassword}. Share it privately; they must change it when they sign in.`
            : 'Customer details updated.';
        await loadCustomers();
    } catch (error) {
        editMessage.textContent = error.message;
    } finally {
        saveButton.disabled = false;
    }
});

document.querySelector('#admin-logout').addEventListener('click', async () => {
    try {
        await apiRequest('/api/logout', { method: 'POST' });
        window.location.replace('account.html#admin');
    } catch (error) {
        customerListMessage.textContent = error.message;
    }
});

document.querySelector('#reload-customers').addEventListener('click', loadCustomers);

function updateRateHint() {
    const selectedCustomerId = customerSelect.value;
    const lastRate = customerRates.get(selectedCustomerId);
    rateInput.value = '';
    if (!selectedCustomerId) {
        rateHint.textContent = 'Select a customer. The first milk entry needs a rate.';
        return;
    }
    if (lastRate === null || lastRate === undefined) {
        rateHint.textContent = 'No rate has been saved for this customer yet. Enter the starting rate.';
        return;
    }
    rateHint.textContent = `Last saved rate: ${new Intl.NumberFormat('en-IN', {
        style: 'currency',
        currency: 'INR'
    }).format(lastRate)} per litre. Leave the rate blank to reuse it.`;
}

customerSelect.addEventListener('change', updateRateHint);

const adminTabs = [...document.querySelectorAll('[role="tab"]')];

function selectAdminTab(selectedTab, focusTab = false) {
    for (const tab of adminTabs) {
        const selected = tab === selectedTab;
        tab.setAttribute('aria-selected', String(selected));
        tab.tabIndex = selected ? 0 : -1;
        document.querySelector(`#${tab.getAttribute('aria-controls')}`).hidden = !selected;
    }
    if (focusTab) {
        selectedTab.focus();
    }
}

for (const [index, tab] of adminTabs.entries()) {
    tab.addEventListener('click', () => selectAdminTab(tab));
    tab.addEventListener('keydown', (event) => {
        let nextIndex;
        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
            nextIndex = (index + 1) % adminTabs.length;
        } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
            nextIndex = (index - 1 + adminTabs.length) % adminTabs.length;
        } else if (event.key === 'Home') {
            nextIndex = 0;
        } else if (event.key === 'End') {
            nextIndex = adminTabs.length - 1;
        } else {
            return;
        }
        event.preventDefault();
        selectAdminTab(adminTabs[nextIndex], true);
    });
}

setDateToToday(document.querySelector('#record-date'));
setDateToToday(document.querySelector('#adjustment-date'));
setDateToToday(document.querySelector('#export-date'));

async function startAdminPage() {
    try {
        const user = await apiRequest('/api/me');
        await showAdminPanel(user);
    } catch (error) {
        const status = document.querySelector('#admin-auth-status');
        if (error.message === 'Please sign in to continue.' || error.message === 'Your session has expired. Please sign in again.') {
            window.location.replace('account.html#admin');
            return;
        }
        status.textContent = error.message;
    }
}

startAdminPage();
