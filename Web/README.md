# Milk Center customer portal

This site includes a Node.js server for administrator-managed customer accounts and private milk-supply records. It cannot be used as an authenticated portal by opening `index.html` directly; run it through the server instead.

## Run locally on Windows

1. Install Node.js 20 or newer.
2. Open PowerShell in this project folder and install dependencies:

   ```powershell
   npm.cmd install
   ```

3. Create your local environment file:

   ```powershell
   Copy-Item .env.example .env
   notepad .env
   ```

4. In `.env`, replace `ADMIN_EMAIL` and `ADMIN_PASSWORD` with your administrator email and a unique password of at least 12 characters. Keep `.env` private; it is excluded from version control.
5. Start the site:

   ```powershell
   npm.cmd start
   ```

6. Open `http://localhost:3000`. Click **Customer / Admin Login** in the home-page menu or footer. Use the **हिंदी / English** button to switch portal languages. On the shared sign-in page, customers select **Customer login** and sign in with their mobile number and password; after a successful login, this browser remembers the mobile number so later logins ask only for the password. Use **Use a different mobile number** on a shared device or if the administrator changes the customer's number. The administrator selects **Admin login** and enters only the administrator password. The admin workspace is `/admin.html`; if not signed in, it redirects to the shared admin sign-in tab.

The server creates the initial administrator account the first time it starts. After that, the database account is authoritative; changing `.env` does not reset its password.

Administrator sessions expire after 8 hours; customer sessions expire after 7 days. Changing a password signs out the account's other sessions and rotates the current session. API data responses are marked private and non-cacheable, and browser-origin checks protect state-changing API requests.

## Register customers and record milk

Sign in at `/admin.html`. The **Customer registration** tab registers a customer with a name, unique exactly 10-digit mobile number and village; email is optional. Invalid-length phone numbers show a validation alert. The customer's mobile number is both their login ID and temporary password. Share it privately and tell them to change it immediately after their first sign-in to a 6-digit numeric password. A temporary phone-number password is less secure until it is changed, so do not share it publicly. The **Daily milk entry** and **Payments & deductions** tabs include customer search by name, mobile number or village. For a milk entry, enter the date and litres supplied. Enter a rate the first time for that customer or whenever the rate changes. Leave the rate blank to reuse the customer's most recently saved rate; previous milk records are used to initialize rates for existing customers. The server calculates and stores each total in paise.

Customers sign in at `/account.html` using their mobile number and password. After changing the temporary password, they can see only their own dated milk records, quantity, rate and total, plus the milk supplied, amount earned, payments received by the Milk Center and balance due. The **Payments & deductions** admin tab requires a payment amount, milk-quantity correction and note for every entry; payment reduces money due, while the quantity correction reduces the milk total. When recording a payment, the admin can optionally attach one JPG, PNG or WebP receipt photo (up to 2 MB). The photo is stored in the private database and is visible to that customer and admins in payment history; customers cannot access another customer's receipt. The admin sees the amount given by the customer; the customer sees it as received by the Milk Center.

In the admin **REGISTERED ACCOUNTS** tab, view and edit customer details. In the **History & Excel** tab, select a customer to edit or delete individual milk entries and payment/deduction entries. Admins can also delete all milk and payment history for a customer; this cannot be undone. Every adjustment requires the payment amount, milk quantity correction and a note. Download a day's entries or a date range as a UTF-8 CSV spreadsheet that opens in Excel. The latest multi-sheet workbook uses the supplied `All Details of CR.xlsx` as its private template and is refreshed after customer registration/edits, milk and payment entries, history edits/deletions, and when the server starts. It has **Customer Registration**, **Daily Milk Entries**, **Payments & Deductions**, and **Customer Summary** sheets, with customer-wise milk, payment, deductions and balance totals. Customer registrations are sorted by registration date, oldest first. Daily milk entries and payments/deductions are sorted by entry date, newest first; entries on the same date stay in the order they were recorded. On supported browsers, choose the existing `All Details of CR.xlsx` in the save dialog to replace it with the latest records; otherwise the latest workbook downloads with that same filename and can be used to replace the previous copy. From **Customer registration**, use **Edit** to update a customer's name, mobile number, village or optional email. Changing the mobile number resets the temporary password to that new number and signs the customer out; share the new temporary password privately. Customer accounts cannot be self-registered.

The admin **Dashboard** shows the customer count, selected day's milk and payments, and current total balance due. **History & Excel** can prepare and print a date-range report. Saving a milk entry that exactly matches a customer's earlier entry on the same date asks for confirmation first. Download a JSON backup from **Backup and restore**; it contains private customer and transaction data, so store it securely. Restoring a compatible backup replaces current records, saves a safety copy in the private data directory first, and signs users out. The safety copy is named `pre-restore-*.json`.

If an action displays **API endpoint not found**, an older server process may still be running. Stop it with `Ctrl+C` in the terminal where it was started, run `npm.cmd start` again from this project folder, and refresh the page with `Ctrl+F5`.

## Data and deployment

By default, the SQLite database is stored in a `milk-center-private-data` directory beside this project, outside the publicly served website folder. Set `DATA_DIR` to a persistent private directory when deploying. Back up the database while the server is stopped.

For internet deployment, use HTTPS, set `NODE_ENV=production` and `HOST=0.0.0.0`, keep the database on persistent private storage, and store the admin credentials in the host's secret/environment settings. Do not publish `.env` or the database. The first administrator must be provisioned using `ADMIN_EMAIL` and `ADMIN_PASSWORD` before the first server start.
