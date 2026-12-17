/**
 * Emails to guests (hold reminders, Reminders.js; later the booking summary). One sender, so every
 * guest email looks the same: plain text plus simple HTML (right-to-left in Hebrew), from the name
 * "שורשים", with the business address as reply-to. Never throws: a guest email must never undo the
 * work that sent it, and the caller records whether it went out.
 *
 * guestEmail_(to, lang, subject, lines, opts)
 *   lang     'he' | 'en'
 *   lines    paragraphs, in order; '' leaves a gap
 *   opts.rows  optional [[label, value], ...], shown as a two-column table after the lines
 *   opts.attachments  optional blobs; opts.redact  a link the staging capture replaces with [link]
 * Returns { ok: true } or { ok: false, error: 'invalid' | 'quota' | 'send' }.
 */
function guestEmail_(to, lang, subject, lines, opts) {
  var rows = (opts && Array.isArray(opts.rows)) ? opts.rows : [];
  if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(to)) || !subject || !Array.isArray(lines)) return { ok: false, error: 'invalid' };
  var text = lines.join('\n');
  if (rows.length) {
    text += '\n\n' + rows.map(function (row) {
      return String(row[0]) + ': ' + String(row[1]);
    }).join('\n');
  }
  var options = { to: String(to), subject: String(subject), body: text, htmlBody: guestEmailHtml_(lang, lines, rows), name: 'שורשים' };
  if (CONFIG.ownerEmail) options.replyTo = CONFIG.ownerEmail;
  // opts.attachments: blobs (the signed agreement). opts.redact: a secret link the staging capture must not keep.
  if (opts && Array.isArray(opts.attachments) && opts.attachments.length) options.attachments = opts.attachments;
  if (opts && opts.redact) options.captureRedact = String(opts.redact);
  try {
    // Recorded instead of sent on staging (Mail.js); the answer is the same either way.
    sendMail_(options);
    return { ok: true };
  } catch (err) {
    console.error('guest email failed', err);
    return { ok: false, error: /quota|limit|too many/i.test(String(err && err.message)) ? 'quota' : 'send' };
  }
}

/** Escaped text with its https links made clickable (not every mail client does it). */
function guestEmailLinked_(value) {
  return esc_(value).replace(/https:\/\/[^\s<]+/g, function (url) {
    return '<a href="' + url + '" style="color:#1f5f8b">' + url + '</a>';
  });
}

function guestEmailHtml_(lang, lines, rows) {
  var dir = lang === 'en' ? 'ltr' : 'rtl';
  var align = lang === 'en' ? 'left' : 'right';
  var body = lines.map(function (line) {
    return line ? '<p style="margin:0 0 10px">' + esc_(line) + '</p>' : '';
  }).join('');
  if (rows.length) {
    body += '<table role="presentation" style="border-collapse:collapse;margin:6px 0 12px">' + rows.map(function (row) {
      return '<tr><td style="padding:3px 0;color:#6b665e;text-align:' + align + ';padding-' + (dir === 'rtl' ? 'left' : 'right') + ':16px">' +
        esc_(row[0]) + '</td><td style="padding:3px 0;text-align:' + align + '">' + guestEmailLinked_(row[1]) + '</td></tr>';
    }).join('') + '</table>';
  }
  return '<div dir="' + dir + '" style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#2b2a27;max-width:520px">' + body + '</div>';
}
