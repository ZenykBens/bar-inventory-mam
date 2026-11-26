const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const fs = require('fs');
const path = require('path');
const { google } = require('googleapis');
const jwt = require('jsonwebtoken');

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json());

app.use((req, res, next) => {
  res.removeHeader('Content-Security-Policy');
  next();
});

app.get('/.well-known/appspecific/com.chrome.devtools.json', (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.status(200).json({});
});

const oauth2Client = new google.auth.OAuth2(
  process.env.GOOGLE_CLIENT_ID,
  process.env.GOOGLE_CLIENT_SECRET,
  process.env.GOOGLE_REDIRECT_URI || 'http://localhost:3001/auth/callback'
);

const JWT_SECRET = process.env.JWT_SECRET || 'secret-key';
const allowedUsers = new Map();
const fallbackSheetName = process.env.PRODUCTS_SHEET_NAME || 'Товари';
const sessionStorePath = path.join(__dirname, '.auth-sessions.json');
const allowAllUsers = process.env.ALLOW_ALL_USERS === 'true' || process.env.ALLOW_ALL_USERS === '1';
const primaryAdmin = { email: null, tokens: null };

function loadAllowedUsersFromDisk() {
  try {
    if (!fs.existsSync(sessionStorePath)) return;
    const raw = fs.readFileSync(sessionStorePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return;

    for (const [email, userData] of Object.entries(parsed)) {
      allowedUsers.set(email, userData);
    }
  } catch (error) {
    console.warn('Failed to load auth sessions:', error.message);
  }
}

function saveAllowedUsersToDisk() {
  try {
    const payload = Object.fromEntries(allowedUsers.entries());
    fs.writeFileSync(sessionStorePath, JSON.stringify(payload, null, 2));
  } catch (error) {
    console.warn('Failed to save auth sessions:', error.message);
  }
}

function getUserData(email) {
  const cached = allowedUsers.get(email);
  if (cached) return cached;

  try {
    if (!fs.existsSync(sessionStorePath)) return undefined;
    const raw = fs.readFileSync(sessionStorePath, 'utf8');
    const parsed = JSON.parse(raw);
    const userData = parsed?.[email];
    if (userData) {
      allowedUsers.set(email, userData);
      return userData;
    }
  } catch (error) {
    console.warn('Failed to read auth session:', error.message);
  }

  return undefined;
}

function resolveUserData(decodedUser) {
  if (decodedUser?.tokens?.access_token) {
    return {
      email: decodedUser.email,
      userName: decodedUser.name,
      tokens: decodedUser.tokens
    };
  }

  return getUserData(decodedUser?.email);
}

async function hasSheetEditorAccess(tokens, spreadsheetId, email) {
  if (!tokens?.access_token || !spreadsheetId || !email) return false;

  try {
    const client = buildOAuthClient(tokens);
    const drive = google.drive({ version: 'v3', auth: client });
    const response = await drive.permissions.list({
      fileId: spreadsheetId,
      fields: 'permissions(id,emailAddress,role)'
    });

    const permissions = response.data.permissions || [];
    const permission = permissions.find((item) =>
      String(item.emailAddress || '').toLowerCase() === String(email).toLowerCase()
    );

    return ['writer', 'owner'].includes(String(permission?.role || '').toLowerCase());
  } catch (error) {
    console.warn(`Failed to check spreadsheet access for ${email}:`, error.message);
    return false;
  }
}

async function getSheetAuthTokens(userData, spreadsheetId, options = {}) {
  const requireEditor = Boolean(options.requireEditor);
  const configuredAdminEmail = String(process.env.GOOGLE_ADMIN_EMAIL || '').trim().toLowerCase();
  const candidates = [];

  function addCandidate(email) {
    const normalized = String(email || '').trim().toLowerCase();
    if (normalized && !candidates.includes(normalized)) {
      candidates.push(normalized);
    }
  }

  addCandidate(configuredAdminEmail);
  addCandidate(primaryAdmin.email);
  for (const email of allowedUsers.keys()) {
    addCandidate(email);
  }
  addCandidate(userData?.email);

  if (!requireEditor) {
    for (const email of candidates) {
      const candidate = getUserData(email);
      if (candidate?.tokens?.access_token) {
        return candidate.tokens;
      }
    }

    return userData?.tokens || null;
  }

  for (const email of candidates) {
    const candidate = getUserData(email);
    if (!candidate?.tokens?.access_token) continue;

    if (spreadsheetId && await hasSheetEditorAccess(candidate.tokens, spreadsheetId, email)) {
      primaryAdmin.email = email;
      primaryAdmin.tokens = candidate.tokens;
      return candidate.tokens;
    }
  }

  return null;
}

function isGoogleSessionError(error) {
  const message = String(error?.message || '');
  return /No refresh token is set|invalid_grant|token has been expired or revoked|invalid credentials|Google session expired/i.test(message);
}

function quoteSheetName(sheetName) {
  const name = String(sheetName || fallbackSheetName).trim();
  return /[^A-Za-z0-9_]/.test(name) ? `'${name.replace(/'/g, "''")}'` : name;
}

function buildOAuthClient(tokens = null, redirectUri = null) {
  const client = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    redirectUri || process.env.GOOGLE_REDIRECT_URI || 'http://localhost:3001/auth/callback'
  );

  if (tokens?.access_token) {
    client.setCredentials(tokens);
  }

  return client;
}

function getFrontendUrl(req) {
  if (process.env.FRONTEND_URL) {
    return process.env.FRONTEND_URL;
  }

  const host = req.get('x-forwarded-host') || req.get('host');
  if (!host) {
    return 'http://localhost:3000';
  }

  if (/^localhost:3001$|^127\.0\.0\.1:3001$/.test(host)) {
    return 'http://localhost:3000';
  }

  const protocol = req.get('x-forwarded-proto') || req.protocol || 'https';
  return `${protocol}://${host}`;
}

function getOAuthRedirectUri(req) {
  const configured = String(process.env.GOOGLE_REDIRECT_URI || '').trim();
  const frontendUrl = getFrontendUrl(req);
  const isLocalRequest = /^http:\/\/localhost:3000$|^http:\/\/127\.0\.0\.1:3000$/.test(frontendUrl);

  if (configured && (isLocalRequest || !/localhost|127\.0\.0\.1/i.test(configured))) {
    return configured;
  }

  return `${frontendUrl}/auth/callback`;
}

function setPrimaryAdminUser(email, tokens) {
  if (tokens?.access_token) {
    if (!primaryAdmin.email) {
      primaryAdmin.email = email;
      primaryAdmin.tokens = tokens;
      return;
    }

    const currentEmail = String(primaryAdmin.email || '').toLowerCase();
    const nextEmail = String(email || '').toLowerCase();
    if (currentEmail === nextEmail) {
      primaryAdmin.tokens = tokens;
    }
  }
}

function getSheetInfoFromRange(range) {
  const normalizedRange = String(range || '').trim();
  if (!normalizedRange) return { sheetName: fallbackSheetName, startRow: 1 };

  const match = normalizedRange.match(/^'?([^'!]+)'?!([A-Z]+)(\d+)?(?::([A-Z]+)(\d+)?)?$/i);
  if (!match) return { sheetName: fallbackSheetName, startRow: 1 };

  return {
    sheetName: match[1] ? match[1].trim() : fallbackSheetName,
    startRow: parseInt(match[3] || '1', 10) || 1
  };
}

function getDataStartIndex(rows) {
  const headerText = rows[0] ? rows[0].slice(0, 5).join(' ') : '';
  return rows[0] && /id|name|назва|товар|quantity|кількість|weight|вага/i.test(headerText) ? 1 : 0;
}

function getTargetRowNumber(range, rows, rowIndex) {
  const { startRow } = getSheetInfoFromRange(range);
  const dataStartIndex = getDataStartIndex(rows);
  return startRow + dataStartIndex + rowIndex;
}

async function readSheetRows(sheets, spreadsheetId, preferredRanges = []) {
  const candidates = [...preferredRanges];
  const sheetNames = ['Товари', 'Products', 'products', 'Лист1', 'Sheet1', 'Доступ', 'Access'];

  for (const name of sheetNames) {
    candidates.push(`${name}!A2:E`, `${name}!A1:E`, `${name}!A:Z`, `${name}!A1:Z`);
  }

  candidates.push('A2:E', 'A1:E', 'A:Z', 'A1:Z');

  const errors = [];

  for (const range of candidates) {
    try {
      const response = await sheets.spreadsheets.values.get({ spreadsheetId, range });
      const rows = response.data.values || [];
      const hasContent = rows.some((row) => row.some((cell) => String(cell || '').trim()));
      if (hasContent) {
        return { range, rows };
      }
    } catch (error) {
      errors.push(`${range}: ${error.message}`);
    }
  }

  try {
    const metadata = await sheets.spreadsheets.get({ spreadsheetId });
    const titles = (metadata.data.sheets || []).map((sheet) => sheet.properties?.title).filter(Boolean);

    for (const title of titles) {
      for (const range of [`${title}!A2:E`, `${title}!A1:E`, `${title}!A:Z`, `${title}!A1:Z`]) {
        try {
          const response = await sheets.spreadsheets.values.get({ spreadsheetId, range });
          const rows = response.data.values || [];
          const hasContent = rows.some((row) => row.some((cell) => String(cell || '').trim()));
          if (hasContent) {
            return { range, rows };
          }
        } catch (error) {
          errors.push(`${range}: ${error.message}`);
        }
      }
    }
  } catch (error) {
    errors.push(`metadata: ${error.message}`);
  }

  throw new Error(errors.slice(0, 8).join(' | '));
}

function findProductColumns(row) {
  const idIndex = row.findIndex((cell) => /^\d{4,}$/.test(String(cell || '').trim()));
  if (idIndex < 0) return null;
  const nameIndex = row.findIndex((cell, index) => index > idIndex && String(cell || '').trim());
  return nameIndex < 0 ? null : { idIndex, nameIndex };
}

async function grantEditorAccessToUser(authClient, spreadsheetId, email) {
  if (!spreadsheetId || !email) return { skipped: true };

  const drive = google.drive({ version: 'v3', auth: authClient });

  try {
    const existingPermissions = await drive.permissions.list({
      fileId: spreadsheetId,
      fields: 'permissions(id,emailAddress,role)'
    });

    const existingPermission = (existingPermissions.data.permissions || []).find((permission) =>
      String(permission.emailAddress || '').toLowerCase() === String(email).toLowerCase()
    );

    if (existingPermission && String(existingPermission.role).toLowerCase() === 'writer') {
      return { granted: true, alreadyExists: true };
    }

    await drive.permissions.create({
      fileId: spreadsheetId,
      requestBody: {
        type: 'user',
        role: 'writer',
        emailAddress: email
      },
      sendNotificationEmail: false
    });

    return { granted: true };
  } catch (error) {
    if (error.code === 409 || /already exists|already been shared/i.test(error.message)) {
      return { granted: false, skipped: true };
    }

    console.warn(`Failed to grant editor access to ${email}:`, error.message);
    return { granted: false, error: error.message };
  }
}

app.get('/auth/url', (req, res) => {
  const scopes = [
    'https://www.googleapis.com/auth/userinfo.email',
    'https://www.googleapis.com/auth/userinfo.profile',
    'https://www.googleapis.com/auth/spreadsheets',
    'https://www.googleapis.com/auth/drive'
  ];
  const authClient = buildOAuthClient(null, getOAuthRedirectUri(req));
  const url = authClient.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: true,
    scope: scopes
  });
  res.json({ url });
});

async function handleAuthCallback(req, res) {
  try {
    const code = req.query?.code || req.body?.code;
    if (!code) {
      return res.status(400).json({ error: 'Missing code' });
    }

    const authClient = buildOAuthClient(null, getOAuthRedirectUri(req));
    const { tokens } = await authClient.getToken(code);
    authClient.setCredentials(tokens);
    const oauth2 = google.oauth2({ auth: authClient, version: 'v2' });
    const userInfo = await oauth2.userinfo.get();
    const userEmail = userInfo.data.email;
    const userName = userInfo.data.name;
    const hasAccess = await checkUserAccess(userEmail, authClient);

    if (!hasAccess && !allowAllUsers) {
      if (req.method === 'GET') {
        const frontendUrl = getFrontendUrl(req);
        return res.redirect(`${frontendUrl}/?auth=denied&email=${encodeURIComponent(userEmail)}`);
      }
      return res.status(403).json({ error: 'Access denied' });
    }

    if (hasAccess || allowAllUsers) {
      setPrimaryAdminUser(userEmail, tokens);
      const sharingTokens = primaryAdmin.tokens?.access_token ? primaryAdmin.tokens : tokens;
      const sharingClient = buildOAuthClient(sharingTokens);
      await grantEditorAccessToUser(sharingClient, process.env.GOOGLE_SHEETS_ID, userEmail);
    }

    const userData = { tokens, userName, email: userEmail };
    allowedUsers.set(userEmail, userData);
    saveAllowedUsersToDisk();
    const jwtToken = jwt.sign({ email: userEmail, name: userName, tokens }, JWT_SECRET, { expiresIn: '24h' });

    if (req.method === 'GET') {
      const frontendUrl = getFrontendUrl(req);
      const redirectUrl = `${frontendUrl}/?token=${encodeURIComponent(jwtToken)}&name=${encodeURIComponent(userName)}&email=${encodeURIComponent(userEmail)}`;
      return res.redirect(redirectUrl);
    }

    res.json({ token: jwtToken, email: userEmail, name: userName });
  } catch (error) {
    res.status(500).json({ error: 'Auth failed', detail: error.message });
  }
}

app.get('/auth/callback', handleAuthCallback);
app.post('/auth/callback', handleAuthCallback);

async function checkUserAccess(email, authClient = oauth2Client) {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const spreadsheetId = process.env.GOOGLE_SHEETS_ID;
  if (!normalizedEmail || !spreadsheetId) {
    console.error('Access check unavailable: missing email or GOOGLE_SHEETS_ID');
    return false;
  }

  try {
    const sheets = google.sheets({ version: 'v4', auth: authClient });
    const metadata = await sheets.spreadsheets.get({
      spreadsheetId,
      fields: 'sheets.properties.title'
    });
    const titles = (metadata.data.sheets || [])
      .map((sheet) => String(sheet.properties?.title || '').trim())
      .filter(Boolean);
    const accessTitles = [
      ...titles.filter((title) => ['доступ', 'access'].includes(title.toLowerCase())),
      ...titles.filter((title) => /доступ|access/i.test(title))
    ].filter((title, index, all) => all.indexOf(title) === index);

    for (const title of accessTitles) {
      try {
        const response = await sheets.spreadsheets.values.get({
          spreadsheetId,
          range: `${quoteSheetName(title)}!A:A`
        });
        const rows = response.data.values || [];
        if (rows.some((row) => String(row[0] || '').trim().toLowerCase() === normalizedEmail)) {
          return true;
        }
      } catch (sheetError) {
        console.warn(`Could not read access list sheet "${title}":`, sheetError.message);
      }
    }

    if (accessTitles.length === 0) {
      console.warn('Access check failed: no sheet named "Доступ" or "Access" was found.');
    }
    return false;
  } catch (error) {
    console.error('Access check failed:', error.message);
    return false;
  }
}

function verifyToken(req, res, next) {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;

    const userData = resolveUserData(decoded);
    if (!userData || !userData.tokens?.access_token) {
      return res.status(401).json({
        error: 'Google session expired',
        detail: 'Please sign in again to restore access to Google Sheets.'
      });
    }

    req.user.session = userData;
    next();
  } catch (error) {
    res.status(401).json({ error: 'Invalid token' });
  }
}

app.get('/api/products', verifyToken, async (req, res) => {
  try {
    const userEmail = req.user.email;
    const userData = getUserData(userEmail);
    if (!userData) return res.status(401).json({ error: 'Not authenticated' });

    const sheetTokens = await getSheetAuthTokens(userData, process.env.GOOGLE_SHEETS_ID, { requireEditor: true });
    if (!sheetTokens?.access_token) {
      return res.status(401).json({
        error: 'Google session expired',
        detail: 'Please sign in again to restore access to Google Sheets.'
      });
    }

    oauth2Client.setCredentials(sheetTokens);
    const sheets = google.sheets({ version: 'v4', auth: oauth2Client });
    const { rows } = await readSheetRows(sheets, process.env.GOOGLE_SHEETS_ID, [
      'Товари!A1:O',
      'Products!A1:O',
      'A1:O'
    ]);

    const products = rows.flatMap((row, index) => {
      const columns = findProductColumns(row);
      if (!columns) return [];
      return [{
        id: String(row[columns.idIndex]).trim(),
        name: String(row[columns.nameIndex]).trim(),
        quantity: Number(row[12]) || 0,
        unit: row.map((cell) => String(cell || '')).find((cell) => /порц|кг\.?/i.test(cell))?.trim() || '',
        sheetRow: getSheetInfoFromRange(range).startRow + index
      }];
    });

    res.json(products);
  } catch (error) {
    console.error('Failed to fetch products:', error.message);
    const status = isGoogleSessionError(error) ? 401 : 500;
    const detail = isGoogleSessionError(error)
      ? 'Google session expired. Please sign in again.'
      : error.message;
    res.status(status).json({ error: 'Failed to fetch', detail });
  }
});

app.post('/api/products/:id/update-weight', verifyToken, async (req, res) => {
  try {
    const userData = req.user.session || resolveUserData(req.user);
    const { value } = req.body;
    const numericValue = Number(String(value ?? '').trim().replace(',', '.'));
    if (!Number.isFinite(numericValue) || numericValue < 0) {
      return res.status(400).json({ error: 'Введіть невід’ємне число' });
    }

    const sheetTokens = await getSheetAuthTokens(userData, process.env.GOOGLE_SHEETS_ID, { requireEditor: true });
    if (!sheetTokens?.access_token) {
      return res.status(401).json({
        error: 'Google session expired',
        detail: 'Please sign in again to restore access to Google Sheets.'
      });
    }

    oauth2Client.setCredentials(sheetTokens);
    const sheets = google.sheets({ version: 'v4', auth: oauth2Client });
    const { range, rows } = await readSheetRows(sheets, process.env.GOOGLE_SHEETS_ID, [
      'Товари!A1:O',
      'Products!A1:O',
      'A1:O'
    ]);

    const rowIndex = rows.findIndex((row) => {
      const columns = findProductColumns(row);
      return columns && String(row[columns.idIndex]).trim() === String(req.params.id).trim();
    });

    if (rowIndex === -1) return res.status(404).json({ error: 'Not found' });

    const { sheetName, startRow } = getSheetInfoFromRange(range);
    const targetRow = startRow + rowIndex;

    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: process.env.GOOGLE_SHEETS_ID,
      valueInputOption: 'USER_ENTERED',
      resource: {
        data: [
          { range: `${quoteSheetName(sheetName)}!M${targetRow}`, values: [[numericValue]] }
        ]
      }
    });

    res.json({ success: true, value: numericValue });
  } catch (error) {
    console.error('Failed to update weight:', error.message);
    const detail = error.message?.includes('permission')
      ? 'The authenticated Google account needs Editor access to the spreadsheet.'
      : error.message;
    const status = isGoogleSessionError(error) ? 401 : 500;
    res.status(status).json({ error: 'Failed to update weight', detail: isGoogleSessionError(error) ? 'Google session expired. Please sign in again.' : detail });
  }
});

app.post('/api/products', verifyToken, async (req, res) => {
  try {
    const userData = req.user.session || resolveUserData(req.user);
    const { id, name, quantity, unit } = req.body;

    const sheetTokens = await getSheetAuthTokens(userData, process.env.GOOGLE_SHEETS_ID, { requireEditor: true });
    if (!sheetTokens?.access_token) {
      return res.status(401).json({
        error: 'Google session expired',
        detail: 'Please sign in again to restore access to Google Sheets.'
      });
    }

    oauth2Client.setCredentials(sheetTokens);
    const sheets = google.sheets({ version: 'v4', auth: oauth2Client });
    const { range, rows } = await readSheetRows(sheets, process.env.GOOGLE_SHEETS_ID, [
      'Товари!A1:O', 'Products!A1:O', 'A1:O'
    ]);

    const { sheetName } = getSheetInfoFromRange(range);
    const template = rows.find((row) => findProductColumns(row));
    const columns = template && findProductColumns(template);
    if (!columns) return res.status(400).json({ error: 'Не вдалося визначити структуру аркуша товарів' });
    const unitIndex = template.findIndex((cell) => /порц|кг\.?/i.test(String(cell || '')));
    const newRow = Array(15).fill('');
    newRow[columns.idIndex] = id;
    newRow[columns.nameIndex] = name;
    if (unitIndex >= 0 && unitIndex < 11) newRow[unitIndex] = unit || 'порц.';
    newRow[12] = quantity ?? '';

    await sheets.spreadsheets.values.append({
      spreadsheetId: process.env.GOOGLE_SHEETS_ID,
      range: `${quoteSheetName(sheetName)}!A:O`,
      valueInputOption: 'USER_ENTERED',
      resource: { values: [newRow] }
    });

    res.json({ success: true });
  } catch (error) {
    console.error('Failed to add product:', error.message);
    const detail = error.message?.includes('permission')
      ? 'The authenticated Google account needs Editor access to the spreadsheet.'
      : error.message;
    const status = isGoogleSessionError(error) ? 401 : 500;
    res.status(status).json({ error: 'Failed to add product', detail: isGoogleSessionError(error) ? 'Google session expired. Please sign in again.' : detail });
  }
});

loadAllowedUsersFromDisk();

const frontendBuildPath = path.join(__dirname, 'src', 'build');

if (fs.existsSync(frontendBuildPath)) {
  app.use(express.static(frontendBuildPath));

  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/auth/')) {
      return next();
    }

    res.sendFile(path.join(frontendBuildPath, 'index.html'));
  });
}

const PORT = process.env.PORT || 3001;

if (require.main === module) {
  app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
}

module.exports = {
  app,
  verifyToken,
  getDataStartIndex,
  getSheetInfoFromRange,
  getTargetRowNumber,
  quoteSheetName
};
