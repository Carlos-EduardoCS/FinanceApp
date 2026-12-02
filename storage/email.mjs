import nodemailer from 'nodemailer';

const escapeHTML = value => String(value).replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);

/** Gmail credentials stay on the server; absent configuration disables email recovery. */
export function createGmailResetSender({ user = process.env.GMAIL_USER,
  password = process.env.GMAIL_APP_PASSWORD, transport = null } = {}) {
  const address = typeof user === 'string' ? user.trim().toLowerCase() : '';
  const appPassword = typeof password === 'string' ? password.replace(/\s/g, '') : '';
  const userStatus = !address ? 'missing' : /^[a-z0-9._%+-]+@gmail\.com$/.test(address) ? 'valid' : 'invalid';
  const passwordStatus = !appPassword ? 'missing' : /^[a-zA-Z]{16}$/.test(appPassword) ? 'valid' : 'invalid';
  if (userStatus !== 'valid' || passwordStatus !== 'valid') {
    // Fixed status labels only: never log credential contents or their lengths.
    console.warn(`[aurora-email] Recovery disabled: GMAIL_USER=${userStatus}; GMAIL_APP_PASSWORD=${passwordStatus}`);
    return null;
  }
  let smtp = transport;
  return async ({ email, url }) => {
    smtp ??= nodemailer.createTransport({
      host: 'smtp.gmail.com', port: 465, secure: true,
      auth: { user: address, pass: appPassword },
      tls: { minVersion: 'TLSv1.2' },
      connectionTimeout: 5_000, greetingTimeout: 5_000, socketTimeout: 10_000,
      disableFileAccess: true, disableUrlAccess: true,
    });
    const safeURL = escapeHTML(url);
    await smtp.sendMail({
      from: { name: 'Aurora Finance App', address }, to: { address: email },
      subject: 'Redefina sua senha do Aurora',
      text: `Você solicitou uma nova senha para o Aurora Finance App.\n\nAbra este link, válido por 15 minutos e para um único uso:\n${url}\n\nSe não solicitou a troca, ignore este e-mail. Sua senha permanece igual.`,
      html: `<div style="background:#0b0c0b;color:#f3f4ee;padding:32px;font-family:Arial,sans-serif;line-height:1.6"><h1 style="color:#b8f34a">Aurora</h1><h2>Redefina sua senha</h2><p>Você solicitou uma nova senha para sua conta.</p><p><a href="${safeURL}" style="display:inline-block;background:#b8f34a;color:#192307;padding:14px 22px;border-radius:10px;text-decoration:none;font-weight:bold">Criar nova senha</a></p><p>O link vale por 15 minutos e pode ser usado uma única vez.</p><p>Se não solicitou a troca, ignore este e-mail. Sua senha permanece igual.</p></div>`,
      disableFileAccess: true, disableUrlAccess: true,
    });
  };
}
