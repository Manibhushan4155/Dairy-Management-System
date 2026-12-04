require('dotenv').config();

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');
const Database = require('better-sqlite3');
const express = require('express');
const ExcelJS = require('exceljs');
const { rateLimit } = require('express-rate-limit');
const helmet = require('helmet');

const scrypt = promisify(crypto.scrypt);
const app = express();
const projectRoot = __dirname;
const dataDirectory = path.resolve(
    process.env.DATA_DIR || path.join(projectRoot, '..', 'milk-center-private-data')
);
const liveSpreadsheetPath = path.join(dataDirectory, 'milk-center-records.csv');
const liveWorkbookPath = path.join(dataDirectory, 'All Details of CR.xlsx');
const workbookTemplatePath = path.join(dataDirectory, 'milk-center-template.xlsx');
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '127.0.0.1';
const sessionCookieName = 'milkcenter_session';
const customerSessionDurationSeconds = 7 * 24 * 60 * 60;
const adminSessionDurationSeconds = 8 * 60 * 60;
const passwordHashLength = 64;
const isProduction = process.env.NODE_ENV === 'production';

if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be a valid port number.');
}

fs.mkdirSync(dataDirectory, { recursive: true });
const providedWorkbookTemplatePath = path.resolve(projectRoot, '..', 'All Details of CR.xlsx');
if (!fs.existsSync(workbookTemplatePath) && fs.existsSync(providedWorkbookTemplatePath)) {
    fs.copyFileSync(providedWorkbookTemplatePath, workbookTemplatePath);
}
const database = new Database(path.join(dataDirectory, 'milk-center.sqlite'));
database.pragma('journal_mode = WAL');
database.pragma('foreign_keys = ON');
database.exec(`
    CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        full_name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE COLLATE NOCASE,
        phone TEXT,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('admin', 'customer')),
        must_change_password INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS milk_records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL REFERENCES users(id),
        entry_date TEXT NOT NULL,
        quantity_millilitres INTEGER NOT NULL CHECK (quantity_millilitres > 0),
        rate_paise_per_litre INTEGER NOT NULL CHECK (rate_paise_per_litre > 0),
        total_paise INTEGER NOT NULL CHECK (total_paise > 0),
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS customer_adjustments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL REFERENCES users(id),
        admin_id INTEGER NOT NULL REFERENCES users(id),
        entry_date TEXT NOT NULL,
        payment_paise INTEGER NOT NULL DEFAULT 0 CHECK (payment_paise >= 0),
        milk_deduction_millilitres INTEGER NOT NULL DEFAULT 0 CHECK (milk_deduction_millilitres >= 0),
        note TEXT NOT NULL DEFAULT '',
        receipt_image BLOB,
        receipt_mime TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        CHECK (payment_paise > 0 OR milk_deduction_millilitres > 0)
    );

    CREATE INDEX IF NOT EXISTS milk_records_customer_date
        ON milk_records (customer_id, entry_date DESC, id DESC);

    CREATE INDEX IF NOT EXISTS customer_adjustments_customer_date
        ON customer_adjustments (customer_id, entry_date DESC, id DESC);

    CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions (expires_at);
`);

const userColumns = new Set(database.prepare('PRAGMA table_info(users)').all().map((column) => column.name));
if (!userColumns.has('last_rate_paise_per_litre')) {
    database.exec('ALTER TABLE users ADD COLUMN last_rate_paise_per_litre INTEGER');
}
if (!userColumns.has('village')) {
    database.exec("ALTER TABLE users ADD COLUMN village TEXT NOT NULL DEFAULT ''");
}
const adjustmentColumns = new Set(
    database.prepare('PRAGMA table_info(customer_adjustments)').all().map((column) => column.name)
);
if (!adjustmentColumns.has('receipt_image')) {
    database.exec('ALTER TABLE customer_adjustments ADD COLUMN receipt_image BLOB');
}
if (!adjustmentColumns.has('receipt_mime')) {
    database.exec('ALTER TABLE customer_adjustments ADD COLUMN receipt_mime TEXT');
}
database.exec(`
    UPDATE users
    SET last_rate_paise_per_litre = (
        SELECT milk_records.rate_paise_per_litre
        FROM milk_records
        WHERE milk_records.customer_id = users.id
        ORDER BY milk_records.entry_date DESC, milk_records.id DESC
        LIMIT 1
    )
    WHERE role = 'customer'
        AND last_rate_paise_per_litre IS NULL
        AND EXISTS (
            SELECT 1 FROM milk_records WHERE milk_records.customer_id = users.id
        )
`);

function normalizePhone(phone) {
    if (typeof phone !== 'string' || !/^[+\d\s().-]+$/.test(phone.trim())) {
        return '';
    }
    return phone.replace(/\D/g, '');
}

function isValidPhone(phone) {
    return /^\d{10,15}$/.test(phone);
}

function isValidCustomerPhone(phone) {
    return /^\d{10}$/.test(phone);
}

function migrateCustomerPhones() {
    const customers = database.prepare(`
        SELECT id, phone
        FROM users
        WHERE role = 'customer' AND phone IS NOT NULL AND trim(phone) != ''
    `).all();
    const normalizedPhones = new Map();

    for (const customer of customers) {
        const normalizedPhone = normalizePhone(customer.phone);
        if (!isValidPhone(normalizedPhone)) {
            continue;
        }
        const matchingCustomerId = normalizedPhones.get(normalizedPhone);
        if (matchingCustomerId) {
            throw new Error('Two customer accounts share the same phone number. Resolve duplicate numbers before starting the server.');
        }
        normalizedPhones.set(normalizedPhone, customer.id);
    }

    const migrate = database.transaction(() => {
        const updatePhone = database.prepare('UPDATE users SET phone = ? WHERE id = ?');
        for (const [phone, customerId] of normalizedPhones) {
            updatePhone.run(phone, customerId);
        }
        database.exec(`
            CREATE UNIQUE INDEX IF NOT EXISTS users_customer_phone_unique
            ON users (phone)
            WHERE role = 'customer' AND phone IS NOT NULL AND phone != ''
        `);
    });
    migrate();
}

migrateCustomerPhones();

app.disable('x-powered-by');
if (isProduction) {
    app.set('trust proxy', 1);
}
app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'self'"],
            baseUri: ["'self'"],
            connectSrc: ["'self'"],
            fontSrc: ["'self'", 'https://fonts.gstatic.com'],
            formAction: ["'self'"],
            frameAncestors: ["'none'"],
            imgSrc: ["'self'", 'data:'],
            objectSrc: ["'none'"],
            scriptSrc: ["'self'"],
            styleSrc: ["'self'", 'https://fonts.googleapis.com']
        }
    }
}));
app.use('/api', (request, response, next) => {
    response.setHeader('Cache-Control', 'no-store, private');
    response.setHeader('Pragma', 'no-cache');
    const changesState = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method);
    if (!changesState) return next();

    const source = request.get('origin') || request.get('referer');
    if (!source) return next();
    try {
        const expectedOrigin = new URL(`${request.protocol}://${request.get('host')}`).origin;
        if (new URL(source).origin !== expectedOrigin) {
            return response.status(403).json({ error: 'This request came from an untrusted website. Refresh the Milk Center page and try again.' });
        }
    } catch (error) {
        return response.status(403).json({ error: 'This request came from an untrusted website. Refresh the Milk Center page and try again.' });
    }
    next();
});
const standardJsonParser = express.json({ limit: '32kb' });
const receiptJsonParser = express.json({ limit: '3mb' });
app.use((request, response, next) => {
    if (request.method === 'POST' && request.path === '/api/admin/restore') {
        return next();
    }
    const paymentReceiptRequest = (
        request.method === 'POST' && request.path === '/api/admin/customer-adjustments'
    ) || (
        request.method === 'PATCH' && /^\/api\/admin\/customer-adjustments\/[^/]+$/.test(request.path)
    );
    if (paymentReceiptRequest) {
        return next();
    }
    standardJsonParser(request, response, next);
});

function normalizeEmail(email) {
    return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

function customerPlaceholderEmail(phone) {
    return `phone-${phone}@phone.milkcenter.invalid`;
}

function publicCustomerEmail(email) {
    return email.endsWith('@phone.milkcenter.invalid') ? null : email;
}

function isValidEmail(email) {
    return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function sessionDurationForRole(role) {
    return role === 'admin' ? adminSessionDurationSeconds : customerSessionDurationSeconds;
}

function cookieBaseOptions() {
    return {
        httpOnly: true,
        secure: isProduction,
        sameSite: 'lax',
        path: '/'
    };
}

function cookieOptions(role) {
    return { ...cookieBaseOptions(), maxAge: sessionDurationForRole(role) * 1000 };
}

function getSessionToken(request) {
    const cookies = request.headers.cookie || '';
    const prefix = `${sessionCookieName}=`;
    const cookie = cookies.split(';').map((part) => part.trim()).find((part) => part.startsWith(prefix));

    if (!cookie) {
        return null;
    }

    const token = cookie.slice(prefix.length);
    return /^[A-Za-z0-9_-]{40,60}$/.test(token) ? token : null;
}

function hashSessionToken(token) {
    return crypto.createHash('sha256').update(token).digest('hex');
}

async function hashPassword(password) {
    const salt = crypto.randomBytes(16);
    const hash = await scrypt(password, salt, passwordHashLength, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    return `scrypt$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

async function verifyPassword(password, storedHash) {
    const [algorithm, saltText, hashText] = storedHash.split('$');
    if (algorithm !== 'scrypt' || !saltText || !hashText) {
        return false;
    }

    const expectedHash = Buffer.from(hashText, 'base64url');
    const salt = Buffer.from(saltText, 'base64url');
    const actualHash = await scrypt(password, salt, expectedHash.length, {
        N: 16384,
        r: 8,
        p: 1,
        maxmem: 64 * 1024 * 1024
    });
    return expectedHash.length === actualHash.length && crypto.timingSafeEqual(expectedHash, actualHash);
}

function validatePassword(password) {
    return typeof password === 'string' && password.length >= 12 && password.length <= 200;
}

function validateCustomerPassword(password) {
    return typeof password === 'string' && /^\d{6}$/.test(password);
}

function validateDate(date) {
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return false;
    }
    const parsed = new Date(`${date}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

function makeSession(userId, role, response) {
    const token = crypto.randomBytes(32).toString('base64url');
    const expiresAt = Math.floor(Date.now() / 1000) + sessionDurationForRole(role);
    database.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
        .run(hashSessionToken(token), userId, expiresAt);
    response.cookie(sessionCookieName, token, cookieOptions(role));
}

function currentUser(request, response, next) {
    const token = getSessionToken(request);
    if (!token) {
        return response.status(401).json({ error: 'Please sign in to continue.' });
    }

    const tokenHash = hashSessionToken(token);
    const user = database.prepare(`
        SELECT users.id, users.full_name, users.email, users.role, users.must_change_password
        FROM sessions
        JOIN users ON users.id = sessions.user_id
        WHERE sessions.token_hash = ? AND sessions.expires_at > ?
    `).get(tokenHash, Math.floor(Date.now() / 1000));

    if (!user) {
        return response.status(401).json({ error: 'Your session has expired. Please sign in again.' });
    }

    request.auth = {
        ...user,
        mustChangePassword: Boolean(user.must_change_password),
        tokenHash
    };
    next();
}

function requireAdmin(request, response, next) {
    if (request.auth.role !== 'admin') {
        return response.status(403).json({ error: 'Administrator access is required.' });
    }
    next();
}

async function createInitialAdmin() {
    const adminExists = database.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get();
    if (adminExists) {
        return;
    }

    const email = normalizeEmail(process.env.ADMIN_EMAIL);
    const password = process.env.ADMIN_PASSWORD;
    if (!isValidEmail(email) || !validatePassword(password)) {
        throw new Error('Set ADMIN_EMAIL and a unique ADMIN_PASSWORD (at least 12 characters) in .env before starting.');
    }

    const passwordHash = await hashPassword(password);
    database.prepare(`
        INSERT INTO users (full_name, email, password_hash, role)
        VALUES (?, ?, ?, 'admin')
    `).run('Milk Center Admin', email, passwordHash);
    console.log(`Created initial administrator account: ${email}`);
}

const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many sign-in attempts. Please wait 15 minutes and try again.' }
});

app.post('/api/admin/login', loginLimiter, async (request, response) => {
    const password = request.body?.password;
    if (typeof password !== 'string' || password.length > 200) {
        return response.status(400).json({ error: 'Enter the administrator password.' });
    }

    const admin = database.prepare(`
        SELECT id, full_name, email, password_hash, role, must_change_password
        FROM users
        WHERE role = 'admin'
        ORDER BY id
        LIMIT 1
    `).get();
    if (!admin || !(await verifyPassword(password, admin.password_hash))) {
        return response.status(401).json({ error: 'Administrator password is incorrect.' });
    }

    database.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Math.floor(Date.now() / 1000));
    makeSession(admin.id, admin.role, response);
    response.json({
        id: admin.id,
        fullName: admin.full_name,
        email: admin.email,
        role: admin.role,
        mustChangePassword: Boolean(admin.must_change_password)
    });
});

app.post('/api/login', loginLimiter, async (request, response) => {
    const loginId = typeof request.body?.loginId === 'string'
        ? request.body.loginId.trim()
        : typeof request.body?.email === 'string'
            ? request.body.email.trim()
            : '';
    const email = normalizeEmail(loginId);
    const phone = normalizePhone(loginId);
    const password = request.body?.password;
    if ((!isValidEmail(email) && !isValidPhone(phone)) || typeof password !== 'string' || password.length > 200) {
        return response.status(400).json({ error: 'Invalid mobile number or password.' });
    }

    const user = database.prepare(`
        SELECT id, full_name, email, password_hash, role, must_change_password
        FROM users
        WHERE role = 'customer' AND (email = ? COLLATE NOCASE OR phone = ?)
    `).get(email, phone);
    if (!user || !(await verifyPassword(password, user.password_hash))) {
        return response.status(401).json({ error: 'Invalid mobile number or password.' });
    }

    database.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Math.floor(Date.now() / 1000));
    makeSession(user.id, user.role, response);
    response.json({
        id: user.id,
        fullName: user.full_name,
        email: user.role === 'customer' ? publicCustomerEmail(user.email) : user.email,
        role: user.role,
        mustChangePassword: Boolean(user.must_change_password)
    });
});

app.get('/api/me', currentUser, (request, response) => {
    response.json({
        id: request.auth.id,
        fullName: request.auth.full_name,
        email: request.auth.role === 'customer' ? publicCustomerEmail(request.auth.email) : request.auth.email,
        role: request.auth.role,
        mustChangePassword: request.auth.mustChangePassword
    });
});

app.post('/api/logout', (request, response) => {
    const token = getSessionToken(request);
    if (token) {
        database.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashSessionToken(token));
    }
    response.clearCookie(sessionCookieName, cookieBaseOptions());
    response.status(204).end();
});

app.post('/api/change-password', currentUser, async (request, response) => {
    const currentPassword = request.body?.currentPassword;
    const newPassword = request.body?.newPassword;
    if (request.auth.role === 'customer' ? !validateCustomerPassword(newPassword) : !validatePassword(newPassword)) {
        return response.status(400).json({
            error: request.auth.role === 'customer'
                ? 'Choose a password with exactly 6 digits.'
                : 'Your new password must be at least 12 characters.'
        });
    }
    if (typeof currentPassword !== 'string' || currentPassword.length > 200) {
        return response.status(400).json({ error: 'Enter your current password.' });
    }

    const user = database.prepare('SELECT password_hash FROM users WHERE id = ?').get(request.auth.id);
    if (!user || !(await verifyPassword(currentPassword, user.password_hash))) {
        return response.status(400).json({ error: 'Your current password is incorrect.' });
    }

    const newHash = await hashPassword(newPassword);
    database.prepare(`
        UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?
    `).run(newHash, request.auth.id);
    database.prepare('DELETE FROM sessions WHERE user_id = ?').run(request.auth.id);
    makeSession(request.auth.id, request.auth.role, response);
    response.json({ message: 'Password updated.' });
});

function getCustomerBalance(customerId) {
    const totals = database.prepare(`
        SELECT
            COALESCE((SELECT SUM(quantity_millilitres) FROM milk_records WHERE customer_id = ?), 0) AS supplied_millilitres,
            COALESCE((SELECT SUM(total_paise) FROM milk_records WHERE customer_id = ?), 0) AS earned_paise,
            COALESCE((SELECT SUM(payment_paise) FROM customer_adjustments WHERE customer_id = ?), 0) AS paid_paise,
            COALESCE((SELECT SUM(milk_deduction_millilitres) FROM customer_adjustments WHERE customer_id = ?), 0) AS deducted_millilitres
    `).get(customerId, customerId, customerId, customerId);

    return {
        totalMilkLitres: (totals.supplied_millilitres - totals.deducted_millilitres) / 1000,
        suppliedMilkLitres: totals.supplied_millilitres / 1000,
        milkDeductedLitres: totals.deducted_millilitres / 1000,
        totalEarnedRupees: totals.earned_paise / 100,
        totalPaidRupees: totals.paid_paise / 100,
        amountDueRupees: (totals.earned_paise - totals.paid_paise) / 100
    };
}

function refreshCustomerRate(customerId) {
    const latestRecord = database.prepare(`
        SELECT rate_paise_per_litre
        FROM milk_records
        WHERE customer_id = ?
        ORDER BY entry_date DESC, id DESC
        LIMIT 1
    `).get(customerId);
    database.prepare('UPDATE users SET last_rate_paise_per_litre = ? WHERE id = ?')
        .run(latestRecord?.rate_paise_per_litre ?? null, customerId);
}

function parseMilkValues(body) {
    const quantityLitres = Number(body?.quantityLitres);
    const rateRupeesPerLitre = Number(body?.rateRupeesPerLitre);
    if (!Number.isFinite(quantityLitres) || quantityLitres <= 0 || quantityLitres > 100000) {
        return { error: 'Quantity must be greater than 0 and no more than 100,000 litres.' };
    }
    if (!Number.isFinite(rateRupeesPerLitre) || rateRupeesPerLitre <= 0 || rateRupeesPerLitre > 100000) {
        return { error: 'Rate must be greater than 0 and no more than ₹100,000 per litre.' };
    }
    const quantityMillilitres = Math.round(quantityLitres * 1000);
    const ratePaisePerLitre = Math.round(rateRupeesPerLitre * 100);
    const totalPaise = Math.round(quantityMillilitres * ratePaisePerLitre / 1000);
    if (quantityMillilitres < 1 || ratePaisePerLitre < 1 || totalPaise < 1 || !Number.isSafeInteger(totalPaise)) {
        return { error: 'Quantity or rate is outside the supported range.' };
    }
    return { quantityMillilitres, ratePaisePerLitre, totalPaise };
}

function parseAdjustmentValues(body) {
    const paymentRupees = Number(body?.paymentRupees);
    const milkDeductedLitres = Number(body?.milkDeductedLitres);
    const note = typeof body?.note === 'string' ? body.note.trim() : '';
    if (!Number.isFinite(paymentRupees) || paymentRupees <= 0 || paymentRupees > 100000000) {
        return { error: 'Enter a payment greater than ₹0 and no more than ₹100,000,000.' };
    }
    if (!Number.isFinite(milkDeductedLitres) || milkDeductedLitres <= 0 || milkDeductedLitres > 100000) {
        return { error: 'Enter a milk deduction greater than 0 and no more than 100,000 litres.' };
    }
    if (!note || note.length > 250) {
        return { error: 'Enter a note of no more than 250 characters.' };
    }
    const paymentPaise = Math.round(paymentRupees * 100);
    const milkDeductionMillilitres = Math.round(milkDeductedLitres * 1000);
    if (paymentPaise < 1 || milkDeductionMillilitres < 1) {
        return { error: 'Payment must be at least ₹0.01 and milk deduction at least 0.001 litres.' };
    }
    return { paymentPaise, milkDeductionMillilitres, note };
}

function parseReceiptImage(dataUrl) {
    if (dataUrl === undefined || dataUrl === null || dataUrl === '') {
        return {};
    }
    if (typeof dataUrl !== 'string') {
        return { error: 'Receipt photo must be a valid JPG, PNG or WebP image.' };
    }
    const match = dataUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]*={0,2})$/);
    if (!match) {
        return { error: 'Receipt photo must be a valid JPG, PNG or WebP image.' };
    }
    const image = Buffer.from(match[2], 'base64');
    if (image.length === 0 || image.length > 2 * 1024 * 1024 || image.toString('base64') !== match[2]) {
        return { error: 'Receipt photo must be no larger than 2 MB.' };
    }

    const isJpeg = match[1] === 'image/jpeg' && image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff;
    const isPng = match[1] === 'image/png'
        && image.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const isWebp = match[1] === 'image/webp'
        && image.toString('ascii', 0, 4) === 'RIFF'
        && image.toString('ascii', 8, 12) === 'WEBP';
    if (!isJpeg && !isPng && !isWebp) {
        return { error: 'Receipt photo must be a valid JPG, PNG or WebP image.' };
    }
    return { image, mime: match[1] };
}

app.get('/api/customer/milk-records', currentUser, (request, response) => {
    if (request.auth.mustChangePassword) {
        return response.status(403).json({ error: 'Change your temporary password before viewing your records.' });
    }

    const records = database.prepare(`
        SELECT id, entry_date, quantity_millilitres, rate_paise_per_litre, total_paise
        FROM milk_records
        WHERE customer_id = ?
        ORDER BY entry_date DESC, id DESC
    `).all(request.auth.id);

    const adjustments = database.prepare(`
        SELECT id, entry_date, payment_paise, milk_deduction_millilitres, note,
            receipt_image IS NOT NULL AS has_receipt
        FROM customer_adjustments
        WHERE customer_id = ?
        ORDER BY entry_date DESC, id DESC
    `).all(request.auth.id);

    response.json({
        summary: getCustomerBalance(request.auth.id),
        records: records.map((record) => ({
            id: record.id,
            date: record.entry_date,
            quantityLitres: record.quantity_millilitres / 1000,
            rateRupeesPerLitre: record.rate_paise_per_litre / 100,
            totalRupees: record.total_paise / 100
        })),
        adjustments: adjustments.map((adjustment) => ({
            id: adjustment.id,
            date: adjustment.entry_date,
            paymentRupees: adjustment.payment_paise / 100,
            milkDeductedLitres: adjustment.milk_deduction_millilitres / 1000,
            note: adjustment.note,
            hasReceipt: Boolean(adjustment.has_receipt)
        }))
    });
});

app.get('/api/customer-adjustments/:adjustmentId/receipt', currentUser, (request, response) => {
    if (request.auth.role === 'customer' && request.auth.mustChangePassword) {
        return response.status(403).json({ error: 'Change your temporary password before viewing your records.' });
    }
    const adjustmentId = Number(request.params.adjustmentId);
    if (!Number.isSafeInteger(adjustmentId) || adjustmentId < 1) {
        return response.status(404).json({ error: 'Payment receipt was not found.' });
    }
    const receipt = database.prepare(`
        SELECT customer_id, receipt_image, receipt_mime
        FROM customer_adjustments
        WHERE id = ?
    `).get(adjustmentId);
    if (!receipt || !receipt.receipt_image
        || (request.auth.role === 'customer' && receipt.customer_id !== request.auth.id)) {
        return response.status(404).json({ error: 'Payment receipt was not found.' });
    }
    response.set({
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff'
    });
    response.type(receipt.receipt_mime).send(receipt.receipt_image);
});

app.get('/api/admin/customers', currentUser, requireAdmin, (request, response) => {
    const customers = database.prepare(`
        SELECT id, full_name,
            CASE WHEN email LIKE '%@phone.milkcenter.invalid' THEN NULL ELSE email END AS email,
            phone, village,
            last_rate_paise_per_litre,
            (
                COALESCE((SELECT SUM(total_paise) FROM milk_records WHERE customer_id = users.id), 0)
                - COALESCE((SELECT SUM(payment_paise) FROM customer_adjustments WHERE customer_id = users.id), 0)
            ) AS amount_due_paise
        FROM users
        WHERE role = 'customer'
        ORDER BY created_at ASC, id ASC
    `).all();
    response.json(customers.map((customer) => ({
        ...customer,
        last_rate_rupees_per_litre: customer.last_rate_paise_per_litre === null
            ? null
            : customer.last_rate_paise_per_litre / 100,
        amount_due_rupees: customer.amount_due_paise / 100
    })));
});

app.post('/api/admin/customers', currentUser, requireAdmin, async (request, response) => {
    const fullName = typeof request.body?.fullName === 'string' ? request.body.fullName.trim() : '';
    const email = normalizeEmail(request.body?.email);
    const phone = normalizePhone(request.body?.phone);
    const village = typeof request.body?.village === 'string' ? request.body.village.trim() : '';

    if (fullName.length < 2 || fullName.length > 100) {
        return response.status(400).json({ error: 'Customer name must be between 2 and 100 characters.' });
    }
    if (!isValidCustomerPhone(phone)) {
        return response.status(400).json({ error: 'Enter a mobile number with exactly 10 digits.' });
    }
    if (!village || village.length > 100) {
        return response.status(400).json({ error: 'Enter a village name of no more than 100 characters.' });
    }
    if (email && !isValidEmail(email)) {
        return response.status(400).json({ error: 'Enter a valid customer email address or leave the field blank.' });
    }
    if (database.prepare('SELECT id FROM users WHERE role = ? AND phone = ?').get('customer', phone)) {
        return response.status(409).json({ error: 'A customer account with this mobile number already exists.' });
    }
    if (email && database.prepare('SELECT id FROM users WHERE email = ? COLLATE NOCASE').get(email)) {
        return response.status(409).json({ error: 'An account with this email already exists.' });
    }

    const temporaryPassword = phone;
    const passwordHash = await hashPassword(temporaryPassword);
    const storedEmail = email || customerPlaceholderEmail(phone);
    let result;
    try {
        result = database.prepare(`
            INSERT INTO users (full_name, email, phone, village, password_hash, role, must_change_password)
            VALUES (?, ?, ?, ?, ?, 'customer', 1)
        `).run(fullName, storedEmail, phone, village, passwordHash);
    } catch (error) {
        if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
            return response.status(409).json({ error: 'A customer account with this mobile number or email already exists.' });
        }
        throw error;
    }

    await refreshLiveSpreadsheet();
    response.status(201).json({
        id: Number(result.lastInsertRowid),
        fullName,
        email: email || null,
        phone,
        village,
        temporaryPassword
    });
});

app.patch('/api/admin/customers/:customerId', currentUser, requireAdmin, async (request, response) => {
    const customerId = Number(request.params.customerId);
    const fullName = typeof request.body?.fullName === 'string' ? request.body.fullName.trim() : '';
    const email = normalizeEmail(request.body?.email);
    const phone = normalizePhone(request.body?.phone);
    const village = typeof request.body?.village === 'string' ? request.body.village.trim() : '';
    if (!Number.isSafeInteger(customerId) || customerId < 1) {
        return response.status(400).json({ error: 'Invalid customer account.' });
    }
    if (fullName.length < 2 || fullName.length > 100) {
        return response.status(400).json({ error: 'Customer name must be between 2 and 100 characters.' });
    }
    if (!isValidCustomerPhone(phone)) {
        return response.status(400).json({ error: 'Enter a mobile number with exactly 10 digits.' });
    }
    if (!village || village.length > 100) {
        return response.status(400).json({ error: 'Enter a village name of no more than 100 characters.' });
    }
    if (email && !isValidEmail(email)) {
        return response.status(400).json({ error: 'Enter a valid email address or leave the field blank.' });
    }

    const existing = database.prepare("SELECT id, phone FROM users WHERE id = ? AND role = 'customer'").get(customerId);
    if (!existing) {
        return response.status(404).json({ error: 'Customer account was not found.' });
    }
    if (database.prepare("SELECT id FROM users WHERE role = 'customer' AND phone = ? AND id != ?").get(phone, customerId)) {
        return response.status(409).json({ error: 'Another customer account already uses this mobile number.' });
    }
    if (email && database.prepare('SELECT id FROM users WHERE email = ? COLLATE NOCASE AND id != ?').get(email, customerId)) {
        return response.status(409).json({ error: 'Another account already uses this email address.' });
    }

    const storedEmail = email || customerPlaceholderEmail(phone);
    const phoneChanged = existing.phone !== phone;
    let newPasswordHash = null;
    if (phoneChanged) {
        newPasswordHash = await hashPassword(phone);
    }

    try {
        const updateCustomer = database.transaction(() => {
            if (phoneChanged) {
                database.prepare(`
                    UPDATE users
                    SET full_name = ?, email = ?, phone = ?, village = ?, password_hash = ?, must_change_password = 1
                    WHERE id = ? AND role = 'customer'
                `).run(fullName, storedEmail, phone, village, newPasswordHash, customerId);
                database.prepare('DELETE FROM sessions WHERE user_id = ?').run(customerId);
            } else {
                database.prepare(`
                    UPDATE users
                    SET full_name = ?, email = ?, phone = ?, village = ?
                    WHERE id = ? AND role = 'customer'
                `).run(fullName, storedEmail, phone, village, customerId);
            }
        });
        updateCustomer();
    } catch (error) {
        if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
            return response.status(409).json({ error: 'Another account already uses this mobile number or email.' });
        }
        throw error;
    }

    await refreshLiveSpreadsheet();
    response.json({
        id: customerId,
        fullName,
        phone,
        village,
        email: email || null,
        phoneChanged,
        temporaryPassword: phoneChanged ? phone : null
    });
});

app.post('/api/admin/milk-records', currentUser, requireAdmin, async (request, response) => {
    const customerId = Number(request.body?.customerId);
    const quantityLitres = Number(request.body?.quantityLitres);
    const submittedRate = request.body?.rateRupeesPerLitre;
    const date = request.body?.date;

    if (!Number.isSafeInteger(customerId) || customerId < 1) {
        return response.status(400).json({ error: 'Choose a customer.' });
    }
    if (!validateDate(date)) {
        return response.status(400).json({ error: 'Enter a valid date.' });
    }
    if (!Number.isFinite(quantityLitres) || quantityLitres <= 0 || quantityLitres > 100000) {
        return response.status(400).json({ error: 'Quantity must be greater than 0 and no more than 100,000 litres.' });
    }
    const customer = database.prepare(`
        SELECT id, last_rate_paise_per_litre
        FROM users
        WHERE id = ? AND role = 'customer'
    `).get(customerId);
    if (!customer) {
        return response.status(404).json({ error: 'Customer account was not found.' });
    }

    const hasNewRate = submittedRate !== undefined
        && submittedRate !== null
        && String(submittedRate).trim() !== '';
    let ratePaisePerLitre;
    if (hasNewRate) {
        const rateRupeesPerLitre = Number(submittedRate);
        if (!Number.isFinite(rateRupeesPerLitre) || rateRupeesPerLitre <= 0 || rateRupeesPerLitre > 100000) {
            return response.status(400).json({ error: 'Rate must be greater than 0 and no more than ₹100,000 per litre.' });
        }
        ratePaisePerLitre = Math.round(rateRupeesPerLitre * 100);
    } else {
        ratePaisePerLitre = customer.last_rate_paise_per_litre;
        if (!ratePaisePerLitre) {
            return response.status(400).json({ error: 'Enter a rate for this customer’s first milk record.' });
        }
    }

    const quantityMillilitres = Math.round(quantityLitres * 1000);
    const totalPaise = Math.round(quantityMillilitres * ratePaisePerLitre / 1000);
    if (quantityMillilitres < 1 || ratePaisePerLitre < 1 || totalPaise < 1 || !Number.isSafeInteger(totalPaise)) {
        return response.status(400).json({ error: 'Quantity or rate is outside the supported range.' });
    }

    const duplicate = database.prepare(`
        SELECT id FROM milk_records
        WHERE customer_id = ? AND entry_date = ?
            AND quantity_millilitres = ? AND rate_paise_per_litre = ?
        LIMIT 1
    `).get(customerId, date, quantityMillilitres, ratePaisePerLitre);
    if (duplicate && request.body?.confirmDuplicate !== true) {
        return response.status(409).json({
            possibleDuplicate: true,
            error: 'An identical milk entry already exists for this customer and date. Save another copy anyway?'
        });
    }

    const saveRecord = database.transaction(() => {
        const result = database.prepare(`
            INSERT INTO milk_records
                (customer_id, entry_date, quantity_millilitres, rate_paise_per_litre, total_paise)
            VALUES (?, ?, ?, ?, ?)
        `).run(customerId, date, quantityMillilitres, ratePaisePerLitre, totalPaise);
        if (hasNewRate) {
            database.prepare('UPDATE users SET last_rate_paise_per_litre = ? WHERE id = ?')
                .run(ratePaisePerLitre, customerId);
        }
        return result;
    });
    const result = saveRecord();

    await refreshLiveSpreadsheet();
    response.status(201).json({
        id: Number(result.lastInsertRowid),
        date,
        quantityLitres: quantityMillilitres / 1000,
        rateRupeesPerLitre: ratePaisePerLitre / 100,
        totalRupees: totalPaise / 100,
        reusedLastRate: !hasNewRate
    });
});

app.get('/api/admin/dashboard', currentUser, requireAdmin, (request, response) => {
    const date = request.query.date || new Date().toISOString().slice(0, 10);
    if (!validateDate(date)) {
        return response.status(400).json({ error: 'Enter a valid dashboard date.' });
    }
    const totals = database.prepare(`
        SELECT
            (SELECT COUNT(*) FROM users WHERE role = 'customer') AS customer_count,
            COALESCE((SELECT SUM(quantity_millilitres) FROM milk_records WHERE entry_date = ?), 0) AS milk_millilitres,
            COALESCE((SELECT SUM(total_paise) FROM milk_records WHERE entry_date = ?), 0) AS earned_paise,
            COALESCE((SELECT SUM(payment_paise) FROM customer_adjustments WHERE entry_date = ?), 0) AS paid_paise,
            COALESCE((SELECT SUM(total_paise) FROM milk_records), 0)
              - COALESCE((SELECT SUM(payment_paise) FROM customer_adjustments), 0) AS due_paise
    `).get(date, date, date);
    const recent = database.prepare(`
        SELECT milk_records.entry_date AS date, users.full_name AS customer,
            users.phone, milk_records.quantity_millilitres, milk_records.rate_paise_per_litre,
            milk_records.total_paise
        FROM milk_records JOIN users ON users.id = milk_records.customer_id
        ORDER BY milk_records.entry_date DESC, milk_records.id DESC LIMIT 8
    `).all();
    response.json({
        date,
        customerCount: totals.customer_count,
        milkLitres: totals.milk_millilitres / 1000,
        earnedRupees: totals.earned_paise / 100,
        paidRupees: totals.paid_paise / 100,
        dueRupees: totals.due_paise / 100,
        recent: recent.map((row) => ({
            date: row.date, customer: row.customer, phone: row.phone,
            quantityLitres: row.quantity_millilitres / 1000,
            rateRupeesPerLitre: row.rate_paise_per_litre / 100,
            totalRupees: row.total_paise / 100
        }))
    });
});

app.get('/api/admin/report', currentUser, requireAdmin, (request, response) => {
    const fromDate = request.query.from || '';
    const toDate = request.query.to || '';
    if ((fromDate && !validateDate(fromDate)) || (toDate && !validateDate(toDate))) {
        return response.status(400).json({ error: 'Enter valid report dates.' });
    }
    if (fromDate && toDate && fromDate > toDate) {
        return response.status(400).json({ error: 'The start date must be on or before the end date.' });
    }
    const milkRows = database.prepare(`
        SELECT milk_records.entry_date AS date, users.full_name AS customer, users.phone,
            milk_records.quantity_millilitres, milk_records.rate_paise_per_litre, milk_records.total_paise
        FROM milk_records JOIN users ON users.id = milk_records.customer_id
        WHERE (? = '' OR milk_records.entry_date >= ?) AND (? = '' OR milk_records.entry_date <= ?)
        ORDER BY milk_records.entry_date, users.full_name COLLATE NOCASE, milk_records.id
    `).all(fromDate, fromDate, toDate, toDate);
    const paymentRows = database.prepare(`
        SELECT customer_adjustments.entry_date AS date, users.full_name AS customer, users.phone,
            customer_adjustments.payment_paise, customer_adjustments.milk_deduction_millilitres,
            customer_adjustments.note
        FROM customer_adjustments JOIN users ON users.id = customer_adjustments.customer_id
        WHERE (? = '' OR customer_adjustments.entry_date >= ?) AND (? = '' OR customer_adjustments.entry_date <= ?)
        ORDER BY customer_adjustments.entry_date, users.full_name COLLATE NOCASE, customer_adjustments.id
    `).all(fromDate, fromDate, toDate, toDate);
    response.json({
        from: fromDate, to: toDate,
        summary: {
            milkLitres: milkRows.reduce((sum, row) => sum + row.quantity_millilitres, 0) / 1000,
            earnedRupees: milkRows.reduce((sum, row) => sum + row.total_paise, 0) / 100,
            paymentsRupees: paymentRows.reduce((sum, row) => sum + row.payment_paise, 0) / 100,
            deductionsLitres: paymentRows.reduce((sum, row) => sum + row.milk_deduction_millilitres, 0) / 1000
        },
        milk: milkRows.map((row) => ({ date: row.date, customer: row.customer, phone: row.phone,
            quantityLitres: row.quantity_millilitres / 1000, rateRupeesPerLitre: row.rate_paise_per_litre / 100,
            totalRupees: row.total_paise / 100 })),
        payments: paymentRows.map((row) => ({ date: row.date, customer: row.customer, phone: row.phone,
            paymentRupees: row.payment_paise / 100, milkDeductedLitres: row.milk_deduction_millilitres / 1000,
            note: row.note }))
    });
});

function makeBackupPayload() {
    const users = database.prepare(`SELECT id, full_name, email, phone, password_hash, role,
        must_change_password, created_at, last_rate_paise_per_litre, village FROM users ORDER BY id`).all();
    const milkRecords = database.prepare('SELECT * FROM milk_records ORDER BY id').all();
    const adjustments = database.prepare(`SELECT id, customer_id, admin_id, entry_date, payment_paise,
        milk_deduction_millilitres, note, receipt_image, receipt_mime, created_at
        FROM customer_adjustments ORDER BY id`).all().map((row) => ({
        ...row, receipt_image: row.receipt_image ? row.receipt_image.toString('base64') : null
    }));
    return { format: 'milk-center-backup', version: 1, createdAt: new Date().toISOString(), users, milkRecords, adjustments };
}

app.get('/api/admin/backup', currentUser, requireAdmin, (request, response) => {
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.setHeader('Content-Disposition', `attachment; filename="milk-center-backup-${new Date().toISOString().slice(0, 10)}.json"`);
    response.json(makeBackupPayload());
});

app.post('/api/admin/restore', currentUser, requireAdmin, express.json({ limit: '100mb' }), async (request, response) => {
    const backup = request.body;
    if (!backup || backup.format !== 'milk-center-backup' || backup.version !== 1
        || !Array.isArray(backup.users) || !Array.isArray(backup.milkRecords) || !Array.isArray(backup.adjustments)
        || backup.users.length > 100000 || backup.milkRecords.length > 2000000 || backup.adjustments.length > 2000000
        || !backup.users.some((user) => user.role === 'admin')) {
        return response.status(400).json({ error: 'This backup file is not valid for Milk Center.' });
    }
    let restoredCustomers = 0;
    try {
        const safetyPath = path.join(dataDirectory, `pre-restore-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
        await fs.promises.writeFile(safetyPath, JSON.stringify(makeBackupPayload()), { flag: 'wx', mode: 0o600 });
        const restore = database.transaction(() => {
            database.prepare('DELETE FROM sessions').run();
            database.prepare('DELETE FROM customer_adjustments').run();
            database.prepare('DELETE FROM milk_records').run();
            database.prepare('DELETE FROM users').run();
            const addUser = database.prepare(`INSERT INTO users
                (id, full_name, email, phone, password_hash, role, must_change_password, created_at,
                 last_rate_paise_per_litre, village) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
            for (const user of backup.users) addUser.run(user.id, user.full_name, user.email, user.phone,
                user.password_hash, user.role, user.must_change_password, user.created_at,
                user.last_rate_paise_per_litre ?? null, user.village ?? '');
            const addMilk = database.prepare(`INSERT INTO milk_records
                (id, customer_id, entry_date, quantity_millilitres, rate_paise_per_litre, total_paise, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)`);
            for (const row of backup.milkRecords) addMilk.run(row.id, row.customer_id, row.entry_date,
                row.quantity_millilitres, row.rate_paise_per_litre, row.total_paise, row.created_at);
            const addAdjustment = database.prepare(`INSERT INTO customer_adjustments
                (id, customer_id, admin_id, entry_date, payment_paise, milk_deduction_millilitres, note,
                 receipt_image, receipt_mime, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
            for (const row of backup.adjustments) addAdjustment.run(row.id, row.customer_id, row.admin_id,
                row.entry_date, row.payment_paise, row.milk_deduction_millilitres, row.note,
                row.receipt_image ? Buffer.from(row.receipt_image, 'base64') : null, row.receipt_mime, row.created_at);
        });
        restore();
        restoredCustomers = backup.users.filter((user) => user.role === 'customer').length;
    } catch (error) {
        return response.status(400).json({ error: 'Backup could not be restored. The current database was left unchanged.' });
    }
    let spreadsheetWarning = null;
    try { await refreshLiveSpreadsheet(); }
    catch (error) { spreadsheetWarning = 'Records were restored, but the Excel workbook could not be refreshed. Use the Excel export after signing in.'; }
    response.clearCookie(sessionCookieName, cookieBaseOptions());
    response.json({ restored: true, customers: restoredCustomers, spreadsheetWarning });
});

app.post('/api/admin/customer-adjustments', currentUser, requireAdmin, receiptJsonParser, async (request, response) => {
    const customerId = Number(request.body?.customerId);
    const date = request.body?.date;

    if (!Number.isSafeInteger(customerId) || customerId < 1) {
        return response.status(400).json({ error: 'Choose a customer.' });
    }
    if (!validateDate(date)) {
        return response.status(400).json({ error: 'Enter a valid adjustment date.' });
    }
    const adjustmentValues = parseAdjustmentValues(request.body);
    if (adjustmentValues.error) {
        return response.status(400).json({ error: adjustmentValues.error });
    }
    const receiptValues = parseReceiptImage(request.body?.receiptImage);
    if (receiptValues.error) {
        return response.status(400).json({ error: receiptValues.error });
    }
    const { paymentPaise, milkDeductionMillilitres } = adjustmentValues;
    if (receiptValues.image && paymentPaise <= 0) {
        return response.status(400).json({ error: 'Receipt photo can only be added to a payment record.' });
    }

    const saveAdjustment = database.transaction(() => {
        const customer = database.prepare(`
            SELECT id
            FROM users
            WHERE id = ? AND role = 'customer'
        `).get(customerId);
        if (!customer) {
            return { error: 'Customer account was not found.', status: 404 };
        }

        const balance = getCustomerBalance(customerId);
        if (paymentPaise > Math.round(balance.amountDueRupees * 100)) {
            return { error: 'Payment cannot be greater than the customer’s amount due.', status: 400 };
        }
        if (milkDeductionMillilitres > Math.round(balance.totalMilkLitres * 1000)) {
            return { error: 'Milk deduction cannot be greater than the customer’s remaining milk quantity.', status: 400 };
        }

        const result = database.prepare(`
            INSERT INTO customer_adjustments
                (customer_id, admin_id, entry_date, payment_paise, milk_deduction_millilitres, note, receipt_image, receipt_mime)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            customerId,
            request.auth.id,
            date,
            paymentPaise,
            milkDeductionMillilitres,
            adjustmentValues.note,
            receiptValues.image || null,
            receiptValues.mime || null
        );

        return {
            id: Number(result.lastInsertRowid),
            balance: getCustomerBalance(customerId)
        };
    });
    const result = saveAdjustment();
    if (result.error) {
        return response.status(result.status).json({ error: result.error });
    }
    await refreshLiveSpreadsheet();
    response.status(201).json({
        id: result.id,
        balance: result.balance,
        paymentRupees: paymentPaise / 100,
        milkDeductedLitres: milkDeductionMillilitres / 1000,
        hasReceipt: Boolean(receiptValues.image)
    });
});

app.get('/api/admin/customers/:customerId/history', currentUser, requireAdmin, (request, response) => {
    const customerId = Number(request.params.customerId);
    if (!Number.isSafeInteger(customerId) || customerId < 1) {
        return response.status(400).json({ error: 'Invalid customer account.' });
    }
    const customer = database.prepare(`
        SELECT id, full_name FROM users WHERE id = ? AND role = 'customer'
    `).get(customerId);
    if (!customer) {
        return response.status(404).json({ error: 'Customer account was not found.' });
    }
    const records = database.prepare(`
        SELECT id, entry_date, quantity_millilitres, rate_paise_per_litre, total_paise
        FROM milk_records WHERE customer_id = ?
        ORDER BY entry_date DESC, id DESC
    `).all(customerId);
    const adjustments = database.prepare(`
        SELECT id, entry_date, payment_paise, milk_deduction_millilitres, note,
            receipt_image IS NOT NULL AS has_receipt
        FROM customer_adjustments WHERE customer_id = ?
        ORDER BY entry_date DESC, id DESC
    `).all(customerId);
    response.json({
        customer,
        records: records.map((record) => ({
            id: record.id,
            date: record.entry_date,
            quantityLitres: record.quantity_millilitres / 1000,
            rateRupeesPerLitre: record.rate_paise_per_litre / 100,
            totalRupees: record.total_paise / 100
        })),
        adjustments: adjustments.map((adjustment) => ({
            id: adjustment.id,
            date: adjustment.entry_date,
            paymentRupees: adjustment.payment_paise / 100,
            milkDeductedLitres: adjustment.milk_deduction_millilitres / 1000,
            note: adjustment.note,
            hasReceipt: Boolean(adjustment.has_receipt)
        }))
    });
});

app.patch('/api/admin/milk-records/:recordId', currentUser, requireAdmin, async (request, response) => {
    const recordId = Number(request.params.recordId);
    const date = request.body?.date;
    if (!Number.isSafeInteger(recordId) || recordId < 1) {
        return response.status(400).json({ error: 'Invalid milk record.' });
    }
    if (!validateDate(date)) {
        return response.status(400).json({ error: 'Enter a valid date.' });
    }
    const values = parseMilkValues(request.body);
    if (values.error) {
        return response.status(400).json({ error: values.error });
    }
    const record = database.prepare(`
        SELECT id, customer_id, total_paise FROM milk_records WHERE id = ?
    `).get(recordId);
    if (!record) {
        return response.status(404).json({ error: 'Milk record was not found.' });
    }
    const updateRecord = database.transaction(() => {
        const paidPaise = database.prepare(`
            SELECT COALESCE(SUM(payment_paise), 0) AS paid
            FROM customer_adjustments WHERE customer_id = ?
        `).get(record.customer_id).paid;
        const otherEarnedPaise = database.prepare(`
            SELECT COALESCE(SUM(total_paise), 0) AS earned
            FROM milk_records WHERE customer_id = ? AND id != ?
        `).get(record.customer_id, recordId).earned;
        if (otherEarnedPaise + values.totalPaise < paidPaise) {
            return { error: 'The edited milk total cannot be less than payments already recorded.', status: 400 };
        }
        database.prepare(`
            UPDATE milk_records
            SET entry_date = ?, quantity_millilitres = ?, rate_paise_per_litre = ?, total_paise = ?
            WHERE id = ?
        `).run(date, values.quantityMillilitres, values.ratePaisePerLitre, values.totalPaise, recordId);
        refreshCustomerRate(record.customer_id);
        return null;
    });
    const updateError = updateRecord();
    if (updateError) {
        return response.status(updateError.status).json({ error: updateError.error });
    }
    await refreshLiveSpreadsheet();
    response.json({
        id: recordId,
        date,
        quantityLitres: values.quantityMillilitres / 1000,
        rateRupeesPerLitre: values.ratePaisePerLitre / 100,
        totalRupees: values.totalPaise / 100
    });
});

app.delete('/api/admin/milk-records/:recordId', currentUser, requireAdmin, async (request, response) => {
    const recordId = Number(request.params.recordId);
    if (!Number.isSafeInteger(recordId) || recordId < 1) {
        return response.status(400).json({ error: 'Invalid milk record.' });
    }
    const record = database.prepare(`
        SELECT id, customer_id, total_paise FROM milk_records WHERE id = ?
    `).get(recordId);
    if (!record) {
        return response.status(404).json({ error: 'Milk record was not found.' });
    }
    const deleteRecord = database.transaction(() => {
        const paidPaise = database.prepare(`
            SELECT COALESCE(SUM(payment_paise), 0) AS paid
            FROM customer_adjustments WHERE customer_id = ?
        `).get(record.customer_id).paid;
        const earnedOtherRecords = database.prepare(`
            SELECT COALESCE(SUM(total_paise), 0) AS earned
            FROM milk_records WHERE customer_id = ? AND id != ?
        `).get(record.customer_id, recordId).earned;
        if (earnedOtherRecords < paidPaise) {
            return { error: 'Delete or correct the related payment first; it exceeds the remaining milk total.', status: 400 };
        }
        database.prepare('DELETE FROM milk_records WHERE id = ?').run(recordId);
        refreshCustomerRate(record.customer_id);
        return null;
    });
    const deleteError = deleteRecord();
    if (deleteError) {
        return response.status(deleteError.status).json({ error: deleteError.error });
    }
    await refreshLiveSpreadsheet();
    response.status(204).end();
});

app.patch('/api/admin/customer-adjustments/:adjustmentId', currentUser, requireAdmin, receiptJsonParser, async (request, response) => {
    const adjustmentId = Number(request.params.adjustmentId);
    const date = request.body?.date;
    if (!Number.isSafeInteger(adjustmentId) || adjustmentId < 1) {
        return response.status(400).json({ error: 'Invalid payment or deduction entry.' });
    }
    if (!validateDate(date)) {
        return response.status(400).json({ error: 'Enter a valid adjustment date.' });
    }
    const values = parseAdjustmentValues(request.body);
    if (values.error) {
        return response.status(400).json({ error: values.error });
    }
    const updateAdjustment = database.transaction(() => {
        const existing = database.prepare(`
            SELECT id, customer_id, payment_paise, milk_deduction_millilitres
            FROM customer_adjustments WHERE id = ?
        `).get(adjustmentId);
        if (!existing) {
            return { error: 'Payment or deduction entry was not found.', status: 404 };
        }
        const balance = getCustomerBalance(existing.customer_id);
        const amountDueBeforeEntryPaise = Math.round(balance.amountDueRupees * 100) + existing.payment_paise;
        const milkBeforeEntryMillilitres = Math.round(balance.totalMilkLitres * 1000) + existing.milk_deduction_millilitres;
        if (values.paymentPaise > amountDueBeforeEntryPaise) {
            return { error: 'Payment cannot be greater than the customer’s amount due.', status: 400 };
        }
        if (values.milkDeductionMillilitres > milkBeforeEntryMillilitres) {
            return { error: 'Milk deduction cannot be greater than the customer’s remaining milk quantity.', status: 400 };
        }
        database.prepare(`
            UPDATE customer_adjustments
            SET entry_date = ?, payment_paise = ?, milk_deduction_millilitres = ?, note = ?
            WHERE id = ?
        `).run(date, values.paymentPaise, values.milkDeductionMillilitres, values.note, adjustmentId);
        return {
            id: adjustmentId,
            balance: getCustomerBalance(existing.customer_id),
            paymentRupees: values.paymentPaise / 100,
            milkDeductedLitres: values.milkDeductionMillilitres / 1000
        };
    });
    const result = updateAdjustment();
    if (result.error) {
        return response.status(result.status).json({ error: result.error });
    }
    await refreshLiveSpreadsheet();
    response.json(result);
});

app.delete('/api/admin/customer-adjustments/:adjustmentId', currentUser, requireAdmin, async (request, response) => {
    const adjustmentId = Number(request.params.adjustmentId);
    if (!Number.isSafeInteger(adjustmentId) || adjustmentId < 1) {
        return response.status(400).json({ error: 'Invalid payment or deduction entry.' });
    }
    const result = database.prepare('DELETE FROM customer_adjustments WHERE id = ?').run(adjustmentId);
    if (result.changes === 0) {
        return response.status(404).json({ error: 'Payment or deduction entry was not found.' });
    }
    await refreshLiveSpreadsheet();
    response.status(204).end();
});

app.delete('/api/admin/customers/:customerId/history', currentUser, requireAdmin, async (request, response) => {
    const customerId = Number(request.params.customerId);
    if (!Number.isSafeInteger(customerId) || customerId < 1) {
        return response.status(400).json({ error: 'Invalid customer account.' });
    }
    const customer = database.prepare(`
        SELECT id FROM users WHERE id = ? AND role = 'customer'
    `).get(customerId);
    if (!customer) {
        return response.status(404).json({ error: 'Customer account was not found.' });
    }
    const deleted = database.transaction(() => {
        const milk = database.prepare('DELETE FROM milk_records WHERE customer_id = ?').run(customerId).changes;
        const adjustments = database.prepare('DELETE FROM customer_adjustments WHERE customer_id = ?').run(customerId).changes;
        refreshCustomerRate(customerId);
        return { milkRecords: milk, adjustments };
    })();
    await refreshLiveSpreadsheet();
    response.json(deleted);
});

function csvCell(value) {
    let text = String(value ?? '');
    if (/^[\s]*[=+\-@]/.test(text)) {
        text = `'${text}`;
    }
    return `"${text.replace(/"/g, '""')}"`;
}

function getCsvContent(fromDate = '', toDate = '') {
    const rows = database.prepare(`
        SELECT entry_date AS date, 'Milk supplied' AS entry_type, full_name AS customer,
            phone, quantity_millilitres / 1000.0 AS quantity_litres,
            rate_paise_per_litre / 100.0 AS rate_rupees,
            total_paise / 100.0 AS amount_rupees, '' AS note
        FROM milk_records
        JOIN users ON users.id = milk_records.customer_id
        WHERE (? = '' OR entry_date >= ?) AND (? = '' OR entry_date <= ?)
        UNION ALL
        SELECT entry_date, 'Payment / deduction', full_name, phone,
            -milk_deduction_millilitres / 1000.0, '', payment_paise / 100.0, note
        FROM customer_adjustments
        JOIN users ON users.id = customer_adjustments.customer_id
        WHERE (? = '' OR entry_date >= ?) AND (? = '' OR entry_date <= ?)
        ORDER BY date ASC, customer ASC, entry_type ASC
    `).all(fromDate, fromDate, toDate, toDate, fromDate, fromDate, toDate, toDate);
    const headers = ['Date', 'Entry type', 'Customer', 'Mobile number', 'Quantity supplied / deducted (L)', 'Rate (₹/L)', 'Payment / value (₹)', 'Note'];
    const lines = [headers.map(csvCell).join(',')];
    for (const row of rows) {
        lines.push([
            row.date,
            row.entry_type,
            row.customer,
            row.phone,
            row.quantity_litres,
            row.rate_rupees,
            row.amount_rupees,
            row.note
        ].map(csvCell).join(','));
    }
    return `\uFEFF${lines.join('\r\n')}\r\n`;
}

function updateWorksheet(workbook, name, headers, columnDefinitions, rows) {
    let worksheet = workbook.getWorksheet(name);
    if (!worksheet) {
        worksheet = workbook.addWorksheet(name);
        worksheet.views = [{ state: 'frozen', ySplit: 1 }];
    }
    const existingRowCount = worksheet.rowCount;
    const columnCount = Math.max(headers.length, worksheet.columnCount);
    for (let rowNumber = 2; rowNumber <= existingRowCount; rowNumber += 1) {
        const row = worksheet.getRow(rowNumber);
        for (let columnNumber = 1; columnNumber <= columnCount; columnNumber += 1) {
            row.getCell(columnNumber).value = null;
        }
    }
    headers.forEach((header, index) => {
        const cell = worksheet.getCell(1, index + 1);
        cell.value = header;
        if (!cell.font?.bold) {
            cell.font = { ...cell.font, bold: true };
        }
        if (columnDefinitions[index]?.width && !worksheet.getColumn(index + 1).width) {
            worksheet.getColumn(index + 1).width = columnDefinitions[index].width;
        }
    });
    rows.forEach((row, rowIndex) => {
        const worksheetRow = worksheet.getRow(rowIndex + 2);
        columnDefinitions.forEach(({ key }, columnIndex) => {
            worksheetRow.getCell(columnIndex + 1).value = row[key];
        });
    });
    if (existingRowCount < rows.length + 1) {
        const sourceRow = worksheet.getRow(2);
        for (let rowNumber = existingRowCount + 1; rowNumber <= rows.length + 1; rowNumber += 1) {
            const targetRow = worksheet.getRow(rowNumber);
            for (let columnNumber = 1; columnNumber <= headers.length; columnNumber += 1) {
                targetRow.getCell(columnNumber).style = { ...sourceRow.getCell(columnNumber).style };
            }
        }
    }
    worksheet.autoFilter = {
        from: 'A1',
        to: `${worksheet.getColumn(headers.length).letter}${Math.max(rows.length + 1, 1)}`
    };
}

async function createLiveWorkbook() {
    const workbook = new ExcelJS.Workbook();
    if (fs.existsSync(workbookTemplatePath)) {
        await workbook.xlsx.readFile(workbookTemplatePath);
    } else {
        workbook.creator = 'Milk Center';
        workbook.created = new Date();
    }

    const customers = database.prepare(`
        SELECT full_name, phone, village,
            CASE WHEN email LIKE '%@phone.milkcenter.invalid' THEN '' ELSE email END AS email,
            created_at
        FROM users
        WHERE role = 'customer'
        ORDER BY id
    `).all();
    const customerColumns = [
        { header: 'Customer name', key: 'full_name', width: 28 },
        { header: 'Mobile number', key: 'phone', width: 18 },
        { header: 'Village', key: 'village', width: 24 },
        { header: 'Email', key: 'email', width: 32 },
        { header: 'Registered on', key: 'created_at', width: 22 }
    ];
    updateWorksheet(workbook, 'Customer Registration',
        customerColumns.map((column) => column.header), customerColumns, customers);

    const milkEntries = database.prepare(`
        SELECT milk_records.entry_date AS date, users.full_name AS customer, users.phone,
            users.village, milk_records.quantity_millilitres / 1000.0 AS quantity_litres,
            milk_records.rate_paise_per_litre / 100.0 AS rate_rupees_per_litre,
            milk_records.total_paise / 100.0 AS total_rupees
        FROM milk_records
        JOIN users ON users.id = milk_records.customer_id
        ORDER BY milk_records.entry_date DESC, milk_records.id ASC
    `).all();
    const milkColumns = [
        { header: 'Date', key: 'date', width: 16 },
        { header: 'Customer', key: 'customer', width: 28 },
        { header: 'Mobile number', key: 'phone', width: 18 },
        { header: 'Village', key: 'village', width: 24 },
        { header: 'Quantity (litres)', key: 'quantity_litres', width: 20 },
        { header: 'Rate (₹/litre)', key: 'rate_rupees_per_litre', width: 18 },
        { header: 'Milk total (₹)', key: 'total_rupees', width: 18 }
    ];
    updateWorksheet(workbook, 'Daily Milk Entries',
        milkColumns.map((column) => column.header), milkColumns, milkEntries);

    const payments = database.prepare(`
        SELECT customer_adjustments.entry_date AS date, users.full_name AS customer,
            users.phone, users.village,
            customer_adjustments.payment_paise / 100.0 AS payment_rupees,
            customer_adjustments.milk_deduction_millilitres / 1000.0 AS milk_deducted_litres,
            customer_adjustments.note
        FROM customer_adjustments
        JOIN users ON users.id = customer_adjustments.customer_id
        ORDER BY customer_adjustments.entry_date DESC, customer_adjustments.id ASC
    `).all();
    const paymentColumns = [
        { header: 'Date', key: 'date', width: 16 },
        { header: 'Customer', key: 'customer', width: 28 },
        { header: 'Mobile number', key: 'phone', width: 18 },
        { header: 'Village', key: 'village', width: 24 },
        { header: 'Payment given (₹)', key: 'payment_rupees', width: 20 },
        { header: 'Milk deducted (litres)', key: 'milk_deducted_litres', width: 24 },
        { header: 'Note', key: 'note', width: 40 }
    ];
    updateWorksheet(workbook, 'Payments & Deductions',
        paymentColumns.map((column) => column.header), paymentColumns, payments);

    const summary = database.prepare(`
        SELECT users.full_name AS customer, users.phone, users.village,
            COALESCE((SELECT SUM(quantity_millilitres) FROM milk_records
                WHERE customer_id = users.id), 0) / 1000.0 AS milk_supplied_litres,
            COALESCE((SELECT SUM(total_paise) FROM milk_records
                WHERE customer_id = users.id), 0) / 100.0 AS milk_total_rupees,
            COALESCE((SELECT SUM(milk_deduction_millilitres) FROM customer_adjustments
                WHERE customer_id = users.id), 0) / 1000.0 AS milk_deducted_litres,
            COALESCE((SELECT SUM(payment_paise) FROM customer_adjustments
                WHERE customer_id = users.id), 0) / 100.0 AS payments_rupees,
            (COALESCE((SELECT SUM(total_paise) FROM milk_records
                WHERE customer_id = users.id), 0)
             - COALESCE((SELECT SUM(payment_paise) FROM customer_adjustments
                WHERE customer_id = users.id), 0)) / 100.0 AS balance_due_rupees
        FROM users
        WHERE users.role = 'customer'
        ORDER BY users.id
    `).all();
    const summaryColumns = [
        { header: 'Customer', key: 'customer', width: 28 },
        { header: 'Mobile number', key: 'phone', width: 18 },
        { header: 'Village', key: 'village', width: 24 },
        { header: 'Milk supplied (litres)', key: 'milk_supplied_litres', width: 24 },
        { header: 'Milk total (₹)', key: 'milk_total_rupees', width: 18 },
        { header: 'Milk deducted (litres)', key: 'milk_deducted_litres', width: 24 },
        { header: 'Payments received (₹)', key: 'payments_rupees', width: 24 },
        { header: 'Balance due (₹)', key: 'balance_due_rupees', width: 20 }
    ];
    updateWorksheet(workbook, 'Customer Summary',
        summaryColumns.map((column) => column.header), summaryColumns, summary);

    await workbook.xlsx.writeFile(liveWorkbookPath);
}

let spreadsheetRefreshQueue = Promise.resolve();
function refreshLiveSpreadsheet() {
    const refresh = async () => {
        await fs.promises.writeFile(liveSpreadsheetPath, getCsvContent(), 'utf8');
        await createLiveWorkbook();
    };
    spreadsheetRefreshQueue = spreadsheetRefreshQueue.then(refresh, refresh);
    return spreadsheetRefreshQueue;
}

app.get('/api/admin/export.csv', currentUser, requireAdmin, (request, response) => {
    const fromDate = request.query.from || '';
    const toDate = request.query.to || '';
    if ((fromDate && !validateDate(fromDate)) || (toDate && !validateDate(toDate))) {
        return response.status(400).json({ error: 'Enter a valid export date or date range.' });
    }
    if (fromDate && toDate && fromDate > toDate) {
        return response.status(400).json({ error: 'The start date must be on or before the end date.' });
    }
    const dateLabel = fromDate && toDate ? `${fromDate}-to-${toDate}` : fromDate || toDate || 'all-dates';
    response.setHeader('Content-Type', 'text/csv; charset=utf-8');
    response.setHeader('Content-Disposition', `attachment; filename="milk-center-records-${dateLabel}.csv"`);
    response.send(getCsvContent(fromDate, toDate));
});

app.get('/api/admin/export.xlsx', currentUser, requireAdmin, async (request, response) => {
    await refreshLiveSpreadsheet();
    const workbookFile = await fs.promises.readFile(liveWorkbookPath);
    response.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    response.setHeader('Content-Disposition', 'attachment; filename="All Details of CR.xlsx"');
    response.send(workbookFile);
});

app.use('/api', (request, response) => {
    response.status(404).json({
        error: 'API endpoint not found. Stop the old server and restart it from this project folder, then refresh the page.'
    });
});

app.use(express.static(projectRoot, {
    dotfiles: 'deny',
    index: 'index.html',
    setHeaders(response, filePath) {
        if (/\.(html|js|css)$/i.test(filePath)) {
            response.setHeader('Cache-Control', 'no-store');
        }
        if (filePath.endsWith('.sqlite') || filePath.endsWith('.db')) {
            response.status(404);
        }
    }
}));

app.use((request, response) => {
    response.status(404).send('Page not found.');
});

app.use((error, request, response, next) => {
    if (response.headersSent) {
        return next(error);
    }
    if (error.type === 'entity.too.large') {
        const message = request.path === '/api/admin/restore'
            ? 'Backup file is too large to restore (maximum 100 MB).'
            : 'Receipt photo must be no larger than 2 MB.';
        return response.status(413).json({ error: message });
    }
    if (error instanceof SyntaxError && error.status === 400 && 'body' in error) {
        return response.status(400).json({ error: 'Request body must be valid JSON.' });
    }
    console.error(error);
    response.status(500).json({ error: 'The server could not complete the request.' });
});

createInitialAdmin()
    .then(() => {
        return refreshLiveSpreadsheet();
    })
    .then(() => {
        app.listen(port, host, () => {
            console.log(`Milk Center is ready at http://localhost:${port}`);
            console.log(`Private database directory: ${dataDirectory}`);
            console.log(`Auto-updated spreadsheet: ${liveWorkbookPath}`);
        });
    })
    .catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    });
