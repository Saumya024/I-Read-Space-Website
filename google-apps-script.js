/**
 * @OnlyCurrentDoc
 *
 * Google Apps Script Web App for Intake Form + Cal.com Booking
 *
 * SETUP INSTRUCTIONS:
 * 1. Open your Google Sheet: https://docs.google.com/spreadsheets/d/1JAJh_uGHo6VBHtWtiiOMzWc0zTnSNX7DPKvbl5e2r68/edit
 * 2. Go to Extensions > Apps Script
 * 3. Delete ALL existing code in the editor, then paste this ENTIRE file
 *    (from line 1 through the end — including the SHEET_NAME constants at the top)
 * 4. Replace 'Sheet1' with your actual sheet tab name if different
 * 5. Project Settings (gear) > enable "Show appsscript.json manifest file in editor"
 *    - Open appsscript.json and paste the contents from appsscript.json in this repo
 *    - This fills oauthScopes + urlFetchWhitelist (the "security limitations" fields)
 * 6. Add Script Properties (Project Settings > Script properties):
 *    - CAL_API_KEY = your Cal.com API key
 *    - RECAPTCHA_SECRET = your reCAPTCHA v3 secret key (never paste keys into this file)
 * 7. Deploy > New deployment > Web app
 *    - Execute as: Me (runs as you — required so anonymous visitors can write to your sheet)
 *    - Who has access: Anyone (required for ireadspace.com visitors without Google login)
 *    - Create a NEW version after every code or manifest change
 * 8. Copy the Web App URL into js/booking-shared.js (GOOGLE_SCRIPT_URL)
 *
 * SECURITY NOTE:
 * "Anyone" access cannot be restricted to ireadspace.com in the deploy dialog.
 * This script validates input, rate-limits by email, rejects honeypot spam,
 * deduplicates Cal.com bookings via idempotency keys, and verifies reCAPTCHA v3 tokens.
 */

const SHEET_NAME = 'Sheet1';
const CAL_USERNAME = 'i-read-space';
const RATE_LIMIT_WINDOW_SEC = 3600;
const IDEMPOTENCY_TTL_SEC = 86400;
const RECAPTCHA_MIN_SCORE = 0.5;
const EVENT_SLUGS = {
  '30': '30min',
  '60': '60min',
  '90': '90min'
};
const ALLOWED_DURATIONS = ['30', '60', '90'];

function normalizeEmail_(email) {
  return String(email || '').trim().toLowerCase();
}

function isHoneypotTriggered_(data) {
  const trap = data && data.website;
  return typeof trap === 'string' && trap.trim() !== '';
}

function dummyEmail_(phone) {
  var digits = String(phone || '').replace(/\D/g, '');
  return 'booking+' + (digits || 'client') + '@ireadspace.com';
}
function bookingEmail_(email, phone) {
  return isValidEmail_(email) ? normalizeEmail_(email) : dummyEmail_(phone);
}
function isValidEmail_(email) {
  if (!email || typeof email !== 'string') return false;
  const trimmed = email.trim();
  return trimmed.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}

function isValidPhone_(phone) {
  if (!phone || typeof phone !== 'string') return false;
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15;
}

function isValidName_(name) {
  if (!name || typeof name !== 'string') return false;
  const trimmed = name.trim();
  return trimmed.length >= 2 && trimmed.length <= 120;
}

function isValidSlotStart_(start) {
  if (!start || typeof start !== 'string') return false;
  const slotTime = new Date(start).getTime();
  if (isNaN(slotTime)) return false;
  return slotTime > Date.now() + (5 * 60 * 1000);
}

function isValidDuration_(duration) {
  return ALLOWED_DURATIONS.indexOf(String(duration)) !== -1;
}

function normalizeIdempotencyKey_(key) {
  if (!key || typeof key !== 'string') return '';
  const trimmed = key.trim();
  if (trimmed.length < 8 || trimmed.length > 64) return '';
  if (!/^[a-zA-Z0-9_-]+$/.test(trimmed)) return '';
  return trimmed;
}

function getIdempotentBookingResult_(key) {
  const normalized = normalizeIdempotencyKey_(key);
  if (!normalized) return null;

  const cache = CacheService.getScriptCache();
  const cacheKey = 'idem_booking_' + normalized;
  const cached = cache.get(cacheKey);
  if (!cached) return null;

  try {
    return JSON.parse(cached);
  } catch (error) {
    return null;
  }
}

function storeIdempotentBookingResult_(key, result) {
  const normalized = normalizeIdempotencyKey_(key);
  if (!normalized || !result || !result.success) return;

  const cache = CacheService.getScriptCache();
  cache.put('idem_booking_' + normalized, JSON.stringify(result), IDEMPOTENCY_TTL_SEC);
}

function createBookingWithIdempotency_(data) {
  const idemKey = data.idempotencyKey;
  const cached = getIdempotentBookingResult_(idemKey);
  if (cached) return cached;

  if (!normalizeIdempotencyKey_(idemKey)) {
    return createCalBooking_(data);
  }

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    const retry = getIdempotentBookingResult_(idemKey);
    if (retry) return retry;
    return {
      success: false,
      error: 'Please wait a moment and try again.'
    };
  }

  try {
    const again = getIdempotentBookingResult_(idemKey);
    if (again) return again;

    const result = createCalBooking_(data);
    if (result && result.success) {
      storeIdempotentBookingResult_(idemKey, result);
    }
    return result;
  } finally {
    lock.releaseLock();
  }
}

function verifyRecaptcha_(token, expectedAction) {
  const secret = PropertiesService.getScriptProperties().getProperty('RECAPTCHA_SECRET');
  if (!secret) {
    return { valid: true, skipped: true };
  }

  // Fail OPEN, not closed. reCAPTCHA is a best-effort spam signal, never a
  // hard gate on a genuine booking. If the browser could not produce a token
  // (extension/ad-blocker, script blocked, or — most commonly — the site key
  // is not registered for this domain), let the booking through instead of
  // rejecting every customer. We only block on a *confirmed* bot signal: a
  // token that verifies successfully but scores below the threshold.
  if (!token || typeof token !== 'string' || !token.trim()) {
    return { valid: true, skipped: true, reason: 'missing-token' };
  }

  let response;
  try {
    response = UrlFetchApp.fetch('https://www.google.com/recaptcha/api/siteverify', {
      method: 'post',
      contentType: 'application/x-www-form-urlencoded',
      payload: {
        secret: secret,
        response: token.trim()
      },
      muteHttpExceptions: true
    });
  } catch (error) {
    return { valid: true, skipped: true, reason: 'verify-fetch-failed' };
  }

  let parsed;
  try {
    parsed = JSON.parse(response.getContentText());
  } catch (error) {
    return { valid: true, skipped: true, reason: 'verify-parse-failed' };
  }

  // Token reached Google but was not accepted (expired, duplicate, or the
  // secret/site-key pair is misconfigured). That is "unverifiable", not proof
  // of a bot — fail open.
  if (!parsed.success) {
    return { valid: true, skipped: true, reason: 'verify-not-success' };
  }

  if (expectedAction && parsed.action && parsed.action !== expectedAction) {
    return { valid: true, skipped: true, reason: 'action-mismatch' };
  }

  // Only here is reCAPTCHA actually working: a verified token with a real
  // score. A low score is a genuine bot signal, so keep blocking it.
  const score = typeof parsed.score === 'number' ? parsed.score : 1;
  if (score < RECAPTCHA_MIN_SCORE) {
    return {
      valid: false,
      error: 'We could not verify this submission. Please try again later.'
    };
  }

  return { valid: true, score: score };
}

function checkRateLimit_(email, action) {
  const normalized = normalizeEmail_(email);
  if (!normalized) {
    return { allowed: false, error: 'A valid email is required.' };
  }

  const limits = {
    createBooking: { max: 3, window: RATE_LIMIT_WINDOW_SEC },
    intake: { max: 5, window: RATE_LIMIT_WINDOW_SEC },
    emailCapture: { max: 5, window: RATE_LIMIT_WINDOW_SEC }
  };
  const config = limits[action] || limits.intake;

  const cache = CacheService.getScriptCache();
  const cacheKey = 'rl_' + action + '_' + Utilities.base64EncodeWebSafe(normalized).slice(0, 72);
  const current = cache.get(cacheKey);
  const count = current ? parseInt(current, 10) : 0;

  if (count >= config.max) {
    return {
      allowed: false,
      error: 'Too many submissions from this email. Please try again in an hour.'
    };
  }

  cache.put(cacheKey, String(count + 1), config.window);
  return { allowed: true };
}

function validateBookingRequest_(data) {
  if (isHoneypotTriggered_(data)) {
    return { valid: false, isBot: true };
  }

  const recaptcha = verifyRecaptcha_(data.recaptchaToken, 'booking');
  if (!recaptcha.valid) {
    return { valid: false, error: recaptcha.error };
  }

  if (!isValidName_(data.name)) {
    return { valid: false, error: 'Please enter a valid name.' };
  }
  data.email = bookingEmail_(data.email, data.phone);
  if (data.phone && !isValidPhone_(data.phone)) {
    return { valid: false, error: 'Please enter a valid phone number.' };
  }
  if (!isValidDuration_(data.duration)) {
    return { valid: false, error: 'Invalid session duration.' };
  }
  if (!isValidSlotStart_(data.start)) {
    return { valid: false, error: 'Please choose a valid upcoming time slot.' };
  }

  const rateLimit = checkRateLimit_(data.email, 'createBooking');
  if (!rateLimit.allowed) {
    return { valid: false, error: rateLimit.error };
  }

  return { valid: true };
}

function validateIntakeRequest_(data) {
  if (isHoneypotTriggered_(data)) {
    return { valid: false, isBot: true };
  }

  const recaptcha = verifyRecaptcha_(data.recaptchaToken, 'intake');
  if (!recaptcha.valid) {
    return { valid: false, error: recaptcha.error };
  }

  if (!isValidName_(data.name)) {
    return { valid: false, error: 'Please enter a valid name.' };
  }
  data.email = bookingEmail_(data.email, data.phone);
  if (data.phone && !isValidPhone_(data.phone)) {
    return { valid: false, error: 'Please enter a valid phone number.' };
  }

  const rateLimit = checkRateLimit_(data.email, 'intake');
  if (!rateLimit.allowed) {
    return { valid: false, error: rateLimit.error };
  }

  return { valid: true };
}

function validateEmailCapture_(data) {
  if (isHoneypotTriggered_(data)) {
    return { valid: false, isBot: true };
  }

  const recaptcha = verifyRecaptcha_(data.recaptchaToken, 'email_capture');
  if (!recaptcha.valid) {
    return { valid: false, error: recaptcha.error };
  }

  if (!isValidEmail_(data.email)) {
    return { valid: false, error: 'Please enter a valid email address.' };
  }

  const rateLimit = checkRateLimit_(data.email, 'emailCapture');
  if (!rateLimit.allowed) {
    return { valid: false, error: rateLimit.error };
  }

  return { valid: true };
}

function botSuccessResponse_() {
  return jsonResponse_({
    success: true,
    message: 'Data added successfully'
  });
}

function parseRequest_(e) {
  if (e.postData && e.postData.contents) {
    try {
      return JSON.parse(e.postData.contents);
    } catch (jsonError) {
      if (e.parameter && e.parameter.data) {
        return JSON.parse(e.parameter.data);
      }
      return e.parameter || {};
    }
  }

  if (e.parameter) {
    if (e.parameter.data) {
      return JSON.parse(e.parameter.data);
    }
    return e.parameter;
  }

  return {};
}

function jsonResponse_(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function getCalApiKey_() {
  return PropertiesService.getScriptProperties().getProperty('CAL_API_KEY') || '';
}

function getEventSlug_(duration) {
  return EVENT_SLUGS[String(duration)] || EVENT_SLUGS['60'];
}

function createCalBooking_(data) {
  // Cal.com expects a UTC ISO start; slots arrive with a +05:30 offset.
  var startDate = new Date(data.start);
  const payload = {
    eventTypeSlug: getEventSlug_(data.duration),
    username: CAL_USERNAME,
    start: isNaN(startDate.getTime()) ? data.start : startDate.toISOString(),
    attendee: {
      name: data.name || '',
      email: bookingEmail_(data.email, data.phone),
      timeZone: data.timeZone || 'Asia/Kolkata'
    }
  };

  // Only send a clean E.164 phone; a malformed number must never fail the
  // whole booking (phone is not a required booking field).
  var phone = String(data.phone || '').replace(/[\s\-()]/g, '');
  if (/^\+\d{7,15}$/.test(phone)) {
    payload.attendee.phoneNumber = phone;
  }

  const headers = {
    'cal-api-version': '2024-08-13',
    'Content-Type': 'application/json'
  };

  const apiKey = getCalApiKey_();
  if (apiKey) {
    headers.Authorization = 'Bearer ' + apiKey;
  }

  const response = UrlFetchApp.fetch('https://api.cal.com/v2/bookings', {
    method: 'post',
    headers: headers,
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });

  const status = response.getResponseCode();
  const body = response.getContentText();
  let parsed;

  try {
    parsed = JSON.parse(body);
  } catch (error) {
    return {
      success: false,
      error: 'Invalid response from Cal.com'
    };
  }

  if (status >= 200 && status < 300 && parsed.status === 'success') {
    return {
      success: true,
      data: parsed.data
    };
  }

  const message = parsed && parsed.error && parsed.error.message
    ? parsed.error.message
    : 'Cal.com booking failed';

  // Log status + sanitised message (no attendee PII) so the real cause is
  // visible in Executions and in Vercel logs, instead of every failure
  // looking like a taken slot.
  var safeMessage = String(message)
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '[email]')
    .replace(/\+?\d[\d\s\-]{6,}\d/g, '[phone]')
    .slice(0, 300);
  console.error('Cal.com booking failed: HTTP ' + status + ' ' + safeMessage);

  // Only a genuine availability conflict is a lost slot (refund path).
  // Auth, validation or server errors keep the payment and flag the row
  // for manual confirmation.
  var slotLost = status === 409 ||
    /no available|not available|already booked|slot.*(taken|unavailable)|busy at|conflict/i.test(message);

  return {
    success: false,
    slotLost: slotLost,
    error: message,
    errorDetail: { status: status, message: safeMessage }
  };
}

function saveIntake_(data) {
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try { return saveIntakeLocked_(data); } finally { lock.releaseLock(); }
}
function saveIntakeLocked_(data) {
  const spreadsheetId = '1JAJh_uGHo6VBHtWtiiOMzWc0zTnSNX7DPKvbl5e2r68';
  const spreadsheet = SpreadsheetApp.openById(spreadsheetId);
  const sheet = spreadsheet.getSheetByName(SHEET_NAME);

  if (!sheet) {
    return {
      success: false,
      error: 'Sheet not found: ' + SHEET_NAME
    };
  }

  const lastRow = sheet.getLastRow();
  let headers = [];
  let rowData = [];
  if (lastRow > 0) ensureColumns_(sheet, ['Client Type']);

  if (lastRow === 0) {
    headers = [
      'Name', 'Email', 'Phone', 'Date of Birth', 'Time of Birth', 'Place of Birth',
      'Primary Area', 'Unclear Question', 'Session Type', 'Duration', 'Investment', 'Package',
      'Session Slot', 'Booking UID', 'Timezone', 'Timestamp', 'Client Type'
    ];
    rowData = buildRowData_(headers, data);
    sheet.appendRow(headers);
    sheet.appendRow(rowData);
  } else {
    headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    rowData = buildRowData_(headers, data);
    writeRowAfterData_(sheet, rowData);
  }

  return {
    success: true,
    message: 'Data added successfully'
  };
}

function sheetSafe_(value) {
  // Client-supplied text starting with = + - @ (or tab/CR then one) would
  // otherwise be stored as a Sheets formula.
  if (typeof value === 'string' && /^[\t\r ]*[=+\-@]/.test(value)) return "'" + value;
  return value;
}
function buildRowData_(headers, data) {
  return headers.map(function(header) {
    const normalizedHeader = header.toString().toLowerCase().trim();

    if (normalizedHeader === 'client type') return data.clientType || '';
    if ((normalizedHeader.includes('chart2') || normalizedHeader.includes('chart 2')) && normalizedHeader.includes('name')) return data.chart2_name || '';
    if ((normalizedHeader.includes('chart2') || normalizedHeader.includes('chart 2')) && (normalizedHeader.includes('date of birth') || normalizedHeader.includes('dob'))) return data.chart2_dob || '';
    if ((normalizedHeader.includes('chart2') || normalizedHeader.includes('chart 2')) && (normalizedHeader.includes('time of birth') || normalizedHeader.includes('tob'))) return data.chart2_tob || '';
    if ((normalizedHeader.includes('chart2') || normalizedHeader.includes('chart 2')) && (normalizedHeader.includes('place of birth') || normalizedHeader.includes('pob'))) return data.chart2_pob || '';
    if ((normalizedHeader.includes('chart3') || normalizedHeader.includes('chart 3')) && normalizedHeader.includes('name')) return data.chart3_name || '';
    if ((normalizedHeader.includes('chart3') || normalizedHeader.includes('chart 3')) && (normalizedHeader.includes('date of birth') || normalizedHeader.includes('dob'))) return data.chart3_dob || '';
    if ((normalizedHeader.includes('chart3') || normalizedHeader.includes('chart 3')) && (normalizedHeader.includes('time of birth') || normalizedHeader.includes('tob'))) return data.chart3_tob || '';
    if ((normalizedHeader.includes('chart3') || normalizedHeader.includes('chart 3')) && (normalizedHeader.includes('place of birth') || normalizedHeader.includes('pob'))) return data.chart3_pob || '';
    if (normalizedHeader.includes('name') && !normalizedHeader.includes('phone') && !normalizedHeader.includes('chart')) {
      return data.name || '';
    }
    if (normalizedHeader.includes('email')) return data.email || '';
    if (normalizedHeader.includes('phone')) return data.phone || '';
    if (normalizedHeader.includes('date of birth') || normalizedHeader === 'dob') return data.dob || '';
    if (normalizedHeader.includes('time of birth') || normalizedHeader === 'tob') return data.tob || '';
    if (normalizedHeader.includes('place of birth') || normalizedHeader === 'pob') return data.pob || '';
    if (normalizedHeader.includes('area') || normalizedHeader.includes('guidance')) return data.area || '';
    if (normalizedHeader.includes('unclear') || normalizedHeader.includes('question')) return data.unclear || '';
    if (normalizedHeader.includes('session type')) return data.sessionType || '';
    if (normalizedHeader.includes('duration') || normalizedHeader.includes('minutes')) return data.duration || '';
    if (normalizedHeader === 'amount') {
      if (data.amount === null) return '';
      const raw = String(data.amount != null && data.amount !== '' ? data.amount : (data.investment || data.price || ''));
      const num = parseFloat(raw.replace(/[^0-9.]/g, ''));
      return isNaN(num) ? '' : num;
    }
    if (normalizedHeader === 'currency') {
      if (data.currency === null) return '';
      if (data.currency) return data.currency;
      const raw = String(data.investment || data.price || data.amount || '');
      return raw.replace(/[0-9,.\s]/g, '') || 'INR';
    }
    if (normalizedHeader.includes('investment') || normalizedHeader.includes('investement') || normalizedHeader.includes('price')) {
      return data.investment || data.price || data.amount || '';
    }
    if (normalizedHeader.includes('package')) return data.isPackage ? 'Yes' : 'No';
    if (normalizedHeader.includes('slot start iso')) return data.slotStart || '';
    if (normalizedHeader.includes('session slot') || normalizedHeader.includes('slot')) return data.slotLabel || data.slotStart || '';
    if (normalizedHeader.includes('booking uid') || normalizedHeader.includes('booking id')) return data.bookingUid || '';
    if (normalizedHeader.includes('timezone') || normalizedHeader.includes('time zone')) return data.timeZone || '';
    if (normalizedHeader === 'status') return data.status || '';
    if (normalizedHeader.includes('razorpay order')) return data.orderId || '';
    if (normalizedHeader.includes('razorpay payment')) return data.paymentId || '';
    if (normalizedHeader.includes('timestamp') || normalizedHeader.includes('time stamp') || normalizedHeader.includes('submitted')) return new Date();
    return '';
  }).map(sheetSafe_);
}

function doPost(e) {
  try {
    const data = parseRequest_(e);
    const action = data.action || 'intake';

    if (action === 'createBooking') {
      const bookingCheck = validateBookingRequest_(data);
      if (!bookingCheck.valid) {
        if (bookingCheck.isBot) return botSuccessResponse_();
        return jsonResponse_({ success: false, error: bookingCheck.error });
      }
      return jsonResponse_(createBookingWithIdempotency_(data));
    }

    if (action === 'mentorship' || action === 'mentorshipApplication') {
      if (!isSharedSecretValid_(data)) return jsonResponse_({ success: false, error: 'Not authorised' });
      return jsonResponse_(saveMentorship_(data));
    }

    if (action === 'pendingBooking' || action === 'pendingMentorship' ||
        action === 'fulfilPaid' || action === 'markStatus' ||
        action === 'heldSlots' || action === 'slotHold' ||
        action === 'cancelCalBooking' ||
        action === 'waGetState' || action === 'waSetState' || action === 'waHandoff' || action === 'waClientLookup' ||
        action === 'returningClientLookup' || action === 'returningBooking') {
      if (!isSharedSecretValid_(data)) {
        return jsonResponse_({ success: false, error: 'Not authorised' });
      }
      if (action === 'waGetState') return jsonResponse_({ success: true, state: waGetState_(data.waId) });
      if (action === 'waSetState') return jsonResponse_(waSetState_(data.waId, data.state));
      if (action === 'waHandoff') return jsonResponse_(waHandoff_(data));
      if (action === 'waClientLookup') return jsonResponse_({ success: true, client: waClientLookup_(data.waId) });
      if (action === 'returningClientLookup') return jsonResponse_(returningClientLookup_(data));
      if (action === 'returningBooking') return jsonResponse_(returningBooking_(data.data || {}));
      if (action === 'pendingBooking') return jsonResponse_(savePendingBooking_(data));
      if (action === 'pendingMentorship') return jsonResponse_(savePendingMentorship_(data));
      if (action === 'fulfilPaid') return jsonResponse_(fulfilPaid_(data));
      if (action === 'heldSlots') return jsonResponse_({ success: true, slots: heldSlotStarts_() });
      if (action === 'cancelCalBooking') return jsonResponse_(cancelCalBooking_(data));
      if (action === 'slotHold') {
        return jsonResponse_({ success: true, held: slotHeldFor_(data.slotStart, data.email, data.duration) });
      }
      return jsonResponse_(markStatus_(data));
    }

    if (data.email && !data.name && !data.dob) {
      const captureCheck = validateEmailCapture_(data);
      if (!captureCheck.valid) {
        if (captureCheck.isBot) return botSuccessResponse_();
        return jsonResponse_({ success: false, error: captureCheck.error });
      }
      return jsonResponse_(saveIntake_(data));
    }

    const intakeCheck = validateIntakeRequest_(data);
    if (!intakeCheck.valid) {
      if (intakeCheck.isBot) return botSuccessResponse_();
      return jsonResponse_({ success: false, error: intakeCheck.error });
    }

    return jsonResponse_(saveIntake_(data));
  } catch (error) {
    // Log the real cause to Stackdriver (visible in Executions) but show the
    // visitor a friendly message rather than a raw stack trace.
    console.error('doPost error: ' + (error && error.stack ? error.stack : error));
    return jsonResponse_({
      success: false,
      error: 'Something went wrong. Please try again.'
    });
  }
}

function doGet(e) {
  return jsonResponse_({
    success: true,
    message: 'OK'
  });
}

function testDoPost() {
  // Build a slot 14 days out at 18:00 IST so it is always in the future
  // regardless of today's date, and log it so we can confirm.
  var future = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
  var dateStr = Utilities.formatDate(future, 'Asia/Kolkata', 'yyyy-MM-dd');
  var startIso = dateStr + 'T18:00:00.000+05:30';
  Logger.log('Testing booking with start: ' + startIso);

  const mockEvent = {
    postData: {
      contents: JSON.stringify({
        action: 'createBooking',
        duration: '60',
        start: startIso,
        name: 'Test User',
        email: 'test@example.com',
        phone: '+919999999999',
        timeZone: 'Asia/Kolkata'
      })
    }
  };

  Logger.log(doPost(mockEvent).getContent());
}



function saveMentorship_(data) {
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try { return saveMentorshipLocked_(data); } finally { lock.releaseLock(); }
}
function saveMentorshipLocked_(data) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName('Mentorship Applications');
  if (!sheet) {
    sheet = ss.insertSheet('Mentorship Applications');
    sheet.appendRow(['Timestamp','Name','Email','WhatsApp','Date of Birth','Knows Birth Time','Time of Birth','Place of Birth','Topics','Other Topic','Where You Keep Getting Stuck','Questions Before We Begin','Amount','Currency']);
  }
  var d = data.data || data;
  var headers = ensureColumns_(sheet, ['Status', 'Geo Country']);
  var values = { 'Timestamp': new Date(), 'Name': d.name || '', 'Email': d.email || '', 'WhatsApp': d.whatsapp || '', 'Date of Birth': d.dob || '', 'Knows Birth Time': d.knowsTob || '', 'Time of Birth': d.tob || '', 'Place of Birth': d.pob || '', 'Topics': d.topic || '', 'Other Topic': d.other || '', 'Where You Keep Getting Stuck': d.story || '', 'Questions Before We Begin': d.questions || '', 'Amount': data.amount == null ? '' : data.amount, 'Currency': data.currency || '', 'Status': data.status || 'Application Received', 'Geo Country': data.geoCountry || '' };
  sheet.appendRow(headers.map(function(h) { return sheetSafe_(values[h] == null ? '' : values[h]); }));
  return { success: true, message: 'Mentorship application saved' };
}

// ---------------------------------------------------------------------------
// Razorpay automated checkout (India-first, added 30 Dec 2026).
// Server endpoints in api/razorpay/ call these actions with a shared secret
// stored in Script Properties as APPS_SCRIPT_SHARED_SECRET. The Cal.com
// booking is created here only after verified payment (fulfilPaid), never at
// intake. Sheet columns Status, Razorpay Order ID, Razorpay Payment ID and
// Slot Start ISO are created on first use if missing.
// ---------------------------------------------------------------------------

function isSharedSecretValid_(data) {
  var expected = PropertiesService.getScriptProperties().getProperty('APPS_SCRIPT_SHARED_SECRET') || '';
  return !!expected && !!data.sharedSecret && data.sharedSecret === expected;
}

function ensureColumns_(sheet, names) {
  var headers = sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), 1)).getValues()[0];
  names.forEach(function(name) {
    if (headers.indexOf(name) === -1) {
      sheet.getRange(1, headers.length + 1).setValue(name);
      headers.push(name);
    }
  });
  return headers;
}

function findRowByOrderId_(sheet, orderId) {
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  var col = headers.indexOf('Razorpay Order ID');
  if (col === -1 || sheet.getLastRow() < 2) return null;
  var values = sheet.getRange(2, col + 1, sheet.getLastRow() - 1, 1).getValues();
  for (var i = 0; i < values.length; i++) {
    if (String(values[i][0]) === String(orderId)) {
      return { row: i + 2, headers: headers };
    }
  }
  return null;
}

function setCellByHeader_(sheet, found, header, value) {
  var col = found.headers.indexOf(header);
  if (col !== -1) sheet.getRange(found.row, col + 1).setValue(value);
}

function getCellByHeader_(sheet, found, header) {
  var col = found.headers.indexOf(header);
  return col === -1 ? '' : sheet.getRange(found.row, col + 1).getValue();
}

// Amount/Currency formula columns run to row 201, so appendRow lands new
// bookings at row 202+, far below the real data. Write after the last row
// that has a Name instead.
function writeRowAfterData_(sheet, rowData) {
  var last = Math.max(sheet.getLastRow(), 1);
  var names = sheet.getRange(1, 1, last, 1).getValues();
  var target = 2;
  for (var i = names.length - 1; i >= 1; i--) {
    if (String(names[i][0] || '').trim() !== '') { target = i + 2; break; }
  }
  sheet.getRange(target, 1, 1, rowData.length).setValues([rowData]);
  return target;
}

function savePendingBooking_(data) {
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try { return savePendingBookingLocked_(data); } finally { lock.releaseLock(); }
}
function savePendingBookingLocked_(data) {
  var d = data.data || {};
  var spreadsheet = SpreadsheetApp.openById('1JAJh_uGHo6VBHtWtiiOMzWc0zTnSNX7DPKvbl5e2r68');
  var sheet = spreadsheet.getSheetByName(SHEET_NAME);
  if (!sheet) return { success: false, error: 'Sheet not found' };
  if (findRowByOrderId_(sheet, data.orderId)) return { success: true, duplicate: true };
  var headers = ensureColumns_(sheet, ['Status', 'Razorpay Order ID', 'Razorpay Payment ID', 'Slot Start ISO', 'Booking UID', 'Timezone', 'Client Type']);
  var rowData = buildRowData_(headers, {
    name: d.name, email: bookingEmail_(d.email, d.phone), phone: d.phone, dob: d.dob, tob: d.tob,
    pob: d.pob, area: d.area, unclear: d.unclear, sessionType: d.sessionType,
    duration: d.duration, investment: d.investment, amount: data.amount,
    currency: data.currency, slotLabel: d.slotLabel, slotStart: d.slotStart,
    bookingUid: '', timeZone: d.timeZone, status: data.status || 'Pending Payment',
    clientType: d.clientType || (d.returning ? 'returning_client' : ''),
    chart2_name: d.chart2_name, chart2_dob: d.chart2_dob, chart2_tob: d.chart2_tob, chart2_pob: d.chart2_pob,
    chart3_name: d.chart3_name, chart3_dob: d.chart3_dob, chart3_tob: d.chart3_tob, chart3_pob: d.chart3_pob,
    orderId: data.orderId, paymentId: ''
  });
  writeRowAfterData_(sheet, rowData);
  return { success: true };
}

function savePendingMentorship_(data) {
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try { return savePendingMentorshipLocked_(data); } finally { lock.releaseLock(); }
}
function savePendingMentorshipLocked_(data) {
  var d = data.data || {};
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('Mentorship Applications');
  if (!sheet) {
    sheet = ss.insertSheet('Mentorship Applications');
    sheet.appendRow(['Timestamp','Name','Email','WhatsApp','Date of Birth','Knows Birth Time','Time of Birth','Place of Birth','Topics','Other Topic','Where You Keep Getting Stuck','Questions Before We Begin','Amount','Currency']);
  }
  if (findRowByOrderId_(sheet, data.orderId)) return { success: true, duplicate: true };
  var headers = ensureColumns_(sheet, ['Status', 'Razorpay Order ID', 'Razorpay Payment ID']);
  var values = {
    'Timestamp': new Date(), 'Name': d.name || '', 'Email': d.email || '',
    'WhatsApp': d.whatsapp || '', 'Date of Birth': d.dob || '',
    'Knows Birth Time': d.knowsTob || '', 'Time of Birth': d.tob || '',
    'Place of Birth': d.pob || '', 'Topics': d.topic || '',
    'Other Topic': d.other || '', 'Where You Keep Getting Stuck': d.story || '',
    'Questions Before We Begin': d.questions || '',
    'Amount': data.amount, 'Currency': data.currency,
    'Status': 'Pending Payment', 'Razorpay Order ID': data.orderId,
    'Razorpay Payment ID': ''
  };
  sheet.appendRow(headers.map(function(h) { return sheetSafe_(values[h] != null ? values[h] : ''); }));
  return { success: true };
}

// Idempotent: a Paid row with a Booking UID (sessions) returns as-is, so
// verify + webhook racing each other creates at most one Cal.com booking.
function fulfilPaid_(data) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var spreadsheet = SpreadsheetApp.openById('1JAJh_uGHo6VBHtWtiiOMzWc0zTnSNX7DPKvbl5e2r68');

    var bookings = spreadsheet.getSheetByName(SHEET_NAME);
    var found = bookings ? findRowByOrderId_(bookings, data.orderId) : null;
    if (found) {
      var status = String(getCellByHeader_(bookings, found, 'Status') || '');
      if (/refund|slot lost/i.test(status)) {
        return { success: false, alreadyRefunded: true, kind: 'session' };
      }
      var existingUid = getCellByHeader_(bookings, found, 'Booking UID');
      if (status === 'Paid' && existingUid) {
        return { success: true, kind: 'session', bookingUid: existingUid, alreadyPaid: true, phone: String(getCellByHeader_(bookings, found, 'Phone') || ''), slotStart: String(getCellByHeader_(bookings, found, 'Slot Start ISO') || '') };
      }
      var slotIso = getCellByHeader_(bookings, found, 'Slot Start ISO');
      var cal = createCalBooking_({
        duration: getCellByHeader_(bookings, found, 'Duration'),
        start: slotIso instanceof Date ? slotIso.toISOString() : String(slotIso),
        name: getCellByHeader_(bookings, found, 'Name'),
        email: bookingEmail_(getCellByHeader_(bookings, found, 'Email'), getCellByHeader_(bookings, found, 'Phone')),
        phone: getCellByHeader_(bookings, found, 'Phone'),
        timeZone: getCellByHeader_(bookings, found, 'Timezone') || 'Asia/Kolkata'
      });
      if (!cal.success) {
        setCellByHeader_(bookings, found, 'Razorpay Payment ID', data.paymentId || '');
        if (cal.slotLost) {
          return { success: false, slotLost: true, error: cal.error, errorDetail: cal.errorDetail || null };
        }
        // Paid, but Cal.com failed for a non-availability reason. Keep the
        // payment, flag for manual confirmation; a later fulfilPaid call
        // (webhook retry) tries the booking again.
        setCellByHeader_(bookings, found, 'Status', 'Paid, booking needs manual confirmation');
        return { success: false, bookingFailed: true, error: cal.error, errorDetail: cal.errorDetail || null };
      }
      var uid = cal.data && cal.data.uid ? cal.data.uid : '';
      setCellByHeader_(bookings, found, 'Booking UID', uid);
      setCellByHeader_(bookings, found, 'Status', 'Paid');
      setCellByHeader_(bookings, found, 'Razorpay Payment ID', data.paymentId || '');
      return { success: true, kind: 'session', bookingUid: uid, phone: String(getCellByHeader_(bookings, found, 'Phone') || ''), slotStart: slotIso instanceof Date ? slotIso.toISOString() : String(slotIso) };
    }

    var mentorship = spreadsheet.getSheetByName('Mentorship Applications');
    var mFound = mentorship ? findRowByOrderId_(mentorship, data.orderId) : null;
    if (mFound) {
      var mStatus = String(getCellByHeader_(mentorship, mFound, 'Status') || '');
      if (/refund/i.test(mStatus)) return { success: false, alreadyRefunded: true, kind: 'mentorship' };
      if (mStatus === 'Paid') return { success: true, kind: 'mentorship', alreadyPaid: true };
      setCellByHeader_(mentorship, mFound, 'Status', 'Paid');
      setCellByHeader_(mentorship, mFound, 'Razorpay Payment ID', data.paymentId || '');
      return { success: true, kind: 'mentorship' };
    }

    return { success: false, error: 'Order not found in sheet' };
  } finally {
    lock.releaseLock();
  }
}

// Authorised cleanup/ops action: cancel a Cal.com booking by UID using the
// CAL_API_KEY script property, so no dashboard login is needed. Gated by the
// shared secret like the other Razorpay actions above.
function cancelCalBooking_(data) {
  var uid = String((data && data.bookingUid) || '').trim();
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(uid)) {
    return { success: false, error: 'Invalid booking UID' };
  }
  var apiKey = getCalApiKey_();
  if (!apiKey) return { success: false, error: 'CAL_API_KEY not set' };
  var response = UrlFetchApp.fetch(
    'https://api.cal.com/v2/bookings/' + encodeURIComponent(uid) + '/cancel',
    {
      method: 'post',
      headers: {
        'cal-api-version': '2024-08-13',
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + apiKey
      },
      payload: JSON.stringify({ cancellationReason: String((data && data.reason) || 'Cancelled by I Read Space').slice(0, 200) }),
      muteHttpExceptions: true
    });
  var status = response.getResponseCode();
  var parsed = null;
  try { parsed = JSON.parse(response.getContentText()); } catch (e) {}
  if (status >= 200 && status < 300) {
    return { success: true, bookingUid: uid, status: status };
  }
  var message = parsed && parsed.error && parsed.error.message
    ? String(parsed.error.message).slice(0, 300) : 'Cal.com cancel failed';
  console.error('Cal cancel failed', status, message);
  return { success: false, bookingUid: uid, status: status, error: message };
}

function markStatus_(data) {
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try { return markStatusLocked_(data); } finally { lock.releaseLock(); }
}
function markStatusLocked_(data) {
  var spreadsheet = SpreadsheetApp.openById('1JAJh_uGHo6VBHtWtiiOMzWc0zTnSNX7DPKvbl5e2r68');
  var sheets = [spreadsheet.getSheetByName(SHEET_NAME), spreadsheet.getSheetByName('Mentorship Applications')];
  for (var i = 0; i < sheets.length; i++) {
    if (!sheets[i]) continue;
    var found = findRowByOrderId_(sheets[i], data.orderId);
    if (!found) continue;
    var current = String(getCellByHeader_(sheets[i], found, 'Status') || '');
    if (data.onlyIfPending && current !== 'Pending Payment') return { success: true, skipped: true };
    setCellByHeader_(sheets[i], found, 'Status', data.status || current);
    if (data.paymentId) setCellByHeader_(sheets[i], found, 'Razorpay Payment ID', data.paymentId);
    return { success: true };
  }
  return { success: false, error: 'Order not found in sheet' };
}


// Slots a new checkout must not take: Paid rows (including paid rows whose
// Cal.com booking still needs manual confirmation), plus Pending Payment
// rows from the last 30 minutes and Pending International Payment rows from
// the last 24 hours. Entries carry duration so overlapping starts of a
// different length are blocked too, not only identical starts.
function timestampCol_(headers) {
  var names = ['Time Stamp', 'Timestamp', 'Submitted', 'Submitted At'];
  for (var i = 0; i < names.length; i++) {
    var col = headers.indexOf(names[i]);
    if (col !== -1) return col;
  }
  return -1;
}
function holdState_(status, ts, tsCol) {
  if (status === 'Paid' || status === 'Paid, booking needs manual confirmation') return true;
  if (status !== 'Pending Payment' && status !== 'Pending International Payment') return false;
  if (tsCol === -1) return true; // cannot age pendings without a timestamp column
  var tsMs = ts instanceof Date ? ts.getTime() : new Date(ts).getTime();
  if (!tsMs || isNaN(tsMs)) return false; // blank timestamp: legacy row, do not hold forever
  var windowMs = status === 'Pending International Payment' ? 24 * 60 * 60 * 1000 : 30 * 60 * 1000;
  return tsMs >= Date.now() - windowMs;
}
function heldSlotStarts_() {
  var spreadsheet = SpreadsheetApp.openById('1JAJh_uGHo6VBHtWtiiOMzWc0zTnSNX7DPKvbl5e2r68');
  var sheet = spreadsheet.getSheetByName(SHEET_NAME);
  if (!sheet || sheet.getLastRow() < 2) return [];
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  var statusCol = headers.indexOf('Status');
  var slotCol = headers.indexOf('Slot Start ISO');
  var durationCol = headers.indexOf('Duration');
  var tsCol = timestampCol_(headers);
  if (statusCol === -1 || slotCol === -1) return [];
  var values = sheet.getRange(2, 1, sheet.getLastRow() - 1, headers.length).getValues();
  var out = [];
  values.forEach(function (row) {
    var slot = row[slotCol];
    if (!slot) return;
    var iso = slot instanceof Date ? slot.toISOString() : String(slot);
    var startMs = new Date(iso).getTime();
    if (isNaN(startMs) || startMs + 90 * 60000 < Date.now()) return;
    if (!holdState_(String(row[statusCol] || ''), tsCol === -1 ? null : row[tsCol], tsCol)) return;
    var duration = durationCol === -1 ? 60 : (parseInt(row[durationCol], 10) || 60);
    out.push({ start: iso, duration: duration });
  });
  return out;
}

// Like heldSlotStarts_ for one slot, with overlap by duration. A customer's
// own pending checkout does not block their retry; a Paid row blocks all.
function slotHeldFor_(slotStart, email, duration) {
  var target = new Date(slotStart).getTime();
  if (!target) return false;
  var targetEnd = target + (parseInt(duration, 10) || 60) * 60000;
  var spreadsheet = SpreadsheetApp.openById('1JAJh_uGHo6VBHtWtiiOMzWc0zTnSNX7DPKvbl5e2r68');
  var sheet = spreadsheet.getSheetByName(SHEET_NAME);
  if (!sheet || sheet.getLastRow() < 2) return false;
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  var statusCol = headers.indexOf('Status');
  var slotCol = headers.indexOf('Slot Start ISO');
  var emailCol = headers.indexOf('Email');
  var durationCol = headers.indexOf('Duration');
  var tsCol = timestampCol_(headers);
  if (statusCol === -1 || slotCol === -1) return false;
  var values = sheet.getRange(2, 1, sheet.getLastRow() - 1, headers.length).getValues();
  var mine = String(email || '').trim().toLowerCase();
  for (var i = 0; i < values.length; i++) {
    var row = values[i];
    var slot = row[slotCol];
    if (!slot) continue;
    var iso = slot instanceof Date ? slot.toISOString() : String(slot);
    var rowStart = new Date(iso).getTime();
    if (isNaN(rowStart)) continue;
    var rowEnd = rowStart + (durationCol === -1 ? 60 : (parseInt(row[durationCol], 10) || 60)) * 60000;
    if (!(target < rowEnd && rowStart < targetEnd)) continue;
    var status = String(row[statusCol] || '');
    if (!holdState_(status, tsCol === -1 ? null : row[tsCol], tsCol)) continue;
    if (status.indexOf('Paid') === 0) return true;
    var rowEmail = emailCol === -1 ? '' : String(row[emailCol] || '').trim().toLowerCase();
    if (mine && rowEmail === mine) continue;
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// WhatsApp automation conversation state (30 Dec 2026). One row per WhatsApp
// id in a 'WhatsApp State' tab: flow step, collected booking details,
// fallback count and human-handoff pause. Shared-secret gated like the
// Razorpay actions. Handoff also emails the script owner so Dhanushri is
// alerted even outside the WhatsApp 24 hour window.
// ---------------------------------------------------------------------------

function waStateSheet_() {
  var spreadsheet = SpreadsheetApp.openById('1JAJh_uGHo6VBHtWtiiOMzWc0zTnSNX7DPKvbl5e2r68');
  var sheet = spreadsheet.getSheetByName('WhatsApp State');
  if (!sheet) {
    sheet = spreadsheet.insertSheet('WhatsApp State');
    sheet.appendRow(['WhatsApp ID', 'State JSON', 'Updated']);
  }
  return sheet;
}

function waFindRow_(sheet, waId) {
  if (sheet.getLastRow() < 2) return null;
  var values = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues();
  for (var i = 0; i < values.length; i++) {
    if (String(values[i][0]) === String(waId)) return i + 2;
  }
  return null;
}

function waGetState_(waId) {
  if (!waId) return null;
  var sheet = waStateSheet_();
  var row = waFindRow_(sheet, waId);
  if (!row) return null;
  try { return JSON.parse(sheet.getRange(row, 2).getValue() || 'null'); }
  catch (e) { return null; }
}

function waSetState_(waId, state) {
  if (!waId) return { success: false, error: 'Missing waId' };
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sheet = waStateSheet_();
    var row = waFindRow_(sheet, waId);
    var values = [String(waId), JSON.stringify(state || {}), new Date()];
    if (row) sheet.getRange(row, 1, 1, 3).setValues([values]);
    else sheet.appendRow(values);
    return { success: true };
  } finally {
    lock.releaseLock();
  }
}

function waClientLookup_(waId) {
  var target = String(waId || '').replace(/\D/g, '').slice(-10);
  if (target.length < 10) return null;
  var ss = SpreadsheetApp.openById('1JAJh_uGHo6VBHtWtiiOMzWc0zTnSNX7DPKvbl5e2r68');
  var sources = [
    { sheet: ss.getSheetByName(SHEET_NAME), phone: 'Phone' },
    { sheet: ss.getSheetByName('Mentorship Applications'), phone: 'WhatsApp' }
  ];
  for (var s = 0; s < sources.length; s++) {
    var sheet = sources[s].sheet;
    if (!sheet || sheet.getLastRow() < 2) continue;
    var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
    var phoneCol = headers.indexOf(sources[s].phone);
    if (phoneCol < 0) continue;
    var values = sheet.getRange(2, 1, sheet.getLastRow() - 1, headers.length).getValues();
    for (var i = values.length - 1; i >= 0; i--) {
      var phone = String(values[i][phoneCol] || '').replace(/\D/g, '').slice(-10);
      if (phone !== target) continue;
      var row = {};
      headers.forEach(function(h, j) { row[h] = values[i][j]; });
      var status = String(row.Status || '').toLowerCase();
      var name = String(row.Name || '').trim();
      if (!name || /test/.test(name.toLowerCase())) continue;
      if (/pending|failed|cancel|refund|slot lost/.test(status)) continue;
      return {
        tags: ['existing_client'],
        name: name,
        dob: String(row['Date of Birth'] || ''),
        tob: String(row['Time of Birth'] || ''),
        pob: String(row['Place of Birth'] || '')
      };
    }
  }
  return null;
}

function returningPhoneKey_(phone) {
  var digits = String(phone || '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : '';
}
function returningNameKey_(name) {
  return String(name || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
}
function returningCellText_(value, kind) {
  if (value instanceof Date && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, 'Asia/Kolkata', kind === 'time' ? 'HH:mm' : 'yyyy-MM-dd');
  }
  return String(value == null ? '' : value).trim();
}

// Shared-secret only. The Vercel check endpoint strips client and returns
// status alone; create-order and returningBooking use client server-side.
function returningClientLookup_(data) {
  var target = returningPhoneKey_(data && data.phone);
  if (!target) return { success: true, status: 'not_found' };
  var ss = SpreadsheetApp.openById('1JAJh_uGHo6VBHtWtiiOMzWc0zTnSNX7DPKvbl5e2r68');
  var sources = [
    { sheet: ss.getSheetByName(SHEET_NAME), phone: 'Phone', rank: 2 },
    { sheet: ss.getSheetByName('Mentorship Applications'), phone: 'WhatsApp', rank: 1 }
  ];
  var byIdentity = {};
  sources.forEach(function(source) {
    var sheet = source.sheet;
    if (!sheet || sheet.getLastRow() < 2) return;
    var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
    var phoneCol = headers.indexOf(source.phone);
    if (phoneCol < 0) return;
    var values = sheet.getRange(2, 1, sheet.getLastRow() - 1, headers.length).getValues();
    values.forEach(function(cells, index) {
      if (returningPhoneKey_(cells[phoneCol]) !== target) return;
      var row = {};
      headers.forEach(function(h, j) { row[h] = cells[j]; });
      var name = String(row.Name || '').trim();
      var status = String(row.Status || '').toLowerCase();
      if (!name || /test/.test(name.toLowerCase())) return;
      if (/pending|failed|cancel|refund|slot lost/.test(status)) return;
      var identity = returningNameKey_(name);
      if (!identity) return;
      var tob = returningCellText_(row['Time of Birth'], 'time');
      var unknownTob = /don'?t know|not known|unknown/i.test(tob) ||
        /no|don'?t know|not known/i.test(String(row['Knows Birth Time'] || ''));
      var candidate = {
        name: name,
        email: normalizeEmail_(row.Email),
        dob: returningCellText_(row['Date of Birth'], 'date'),
        tob: unknownTob ? '' : tob,
        pob: returningCellText_(row['Place of Birth']),
        timeOfBirthAccuracy: unknownTob ? "Don't know time of birth" : 'Provided time of birth',
        rank: source.rank,
        rowIndex: index
      };
      var existing = byIdentity[identity];
      if (!existing) { byIdentity[identity] = candidate; return; }
      // Latest booking row wins; fill gaps from older or Mentorship rows.
      var newer = candidate.rank > existing.rank ||
        (candidate.rank === existing.rank && candidate.rowIndex > existing.rowIndex);
      var primary = newer ? candidate : existing;
      var fallback = newer ? existing : candidate;
      ['name', 'email', 'dob', 'tob', 'pob', 'timeOfBirthAccuracy'].forEach(function(key) {
        if (!primary[key] && fallback[key]) primary[key] = fallback[key];
      });
      byIdentity[identity] = primary;
    });
  });
  var clients = Object.keys(byIdentity).map(function(key) { return byIdentity[key]; });
  if (!clients.length) return { success: true, status: 'not_found' };
  var suppliedName = returningNameKey_(data.returningName || data.name);
  if (suppliedName) {
    clients = clients.filter(function(client) {
      var key = returningNameKey_(client.name);
      return key === suppliedName;
    });
    if (!clients.length) return { success: true, status: 'not_found' };
  }
  if (clients.length > 1) return { success: true, status: 'name_required' };
  var client = clients[0];
  client.email = bookingEmail_(client.email, data.phone);
  delete client.rank;
  delete client.rowIndex;
  return { success: true, status: 'matched', client: client };
}

function returningBooking_(data) {
  if (isHoneypotTriggered_(data)) return { success: true, status: 'not_found' };
  var recaptcha = verifyRecaptcha_(data.recaptchaToken, 'booking');
  if (!recaptcha.valid) return { success: false, status: 'matched', error: recaptcha.error };
  var lookup = returningClientLookup_(data);
  if (lookup.status !== 'matched') return { success: false, status: lookup.status };
  var merged = {};
  Object.keys(data).forEach(function(key) { merged[key] = data[key]; });
  merged.name = lookup.client.name;
  merged.email = lookup.client.email;
  merged.dob = lookup.client.dob;
  merged.tob = lookup.client.tob;
  merged.pob = lookup.client.pob;
  merged.timeOfBirthAccuracy = lookup.client.timeOfBirthAccuracy;
  merged.clientType = 'returning_client';
  merged.start = data.slotStart;
  if (!isValidDuration_(merged.duration) || !isValidSlotStart_(merged.start) || !merged.area) {
    return { success: false, status: 'matched', error: 'Please choose a valid upcoming time slot.' };
  }
  var rateLimit = checkRateLimit_(merged.email, 'createBooking');
  if (!rateLimit.allowed) return { success: false, status: 'matched', error: rateLimit.error };
  var cal = createBookingWithIdempotency_(merged);
  if (!cal.success) {
    return { success: false, status: 'matched', error: cal.error || 'That time is no longer available. Please choose another slot.' };
  }
  merged.bookingUid = cal.data && cal.data.uid ? cal.data.uid : '';
  var saved = saveIntake_(merged);
  if (!saved.success) console.error('Returning intake save failed after Cal booking');
  return { success: true, status: 'matched', uid: merged.bookingUid };
}


function waHandoff_(data) {
  try {
    var owner = Session.getEffectiveUser().getEmail();
    if (owner) {
      MailApp.sendEmail(owner,
        'I Read Space WhatsApp handoff: ' + (data.reason || 'human'),
        'A WhatsApp conversation needs Saumyaa.\n\n' +
        'Name: ' + (data.name || '(not given)') + '\n' +
        'WhatsApp: +' + (data.waId || '') + '\n' +
        'Reason: ' + (data.reason || '') + '\n' +
        'Last message: ' + (data.lastMessage || '') + '\n' +
        (data.details ? '\n' + data.details + '\n' : '') + '\n' +
        'Automation is paused for this conversation until 7 quiet days have passed.');
    }
  } catch (e) {
    console.error('waHandoff email failed: ' + e.message);
  }
  return { success: true };
}
