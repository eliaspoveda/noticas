// Sent when someone tries to create an account with an email that already has one. Supabase sends no
// code then, so without this the person would wait for a code that never comes. It reads the same
// whether or not the person asking owns the address, and changes nothing about the account.
export const subject = 'You already have a Noticas account';

const escape = (text: string) => text.replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);

export function accountExistsEmail(appUrl: string) {
  const open = appUrl ? `<p><a href="${escape(appUrl)}">Open Noticas</a></p>` : '';
  const html = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>${subject}</title></head>
  <body style="font:16px/1.5 sans-serif">
    <h1 style="font-size:24px">You already have an account</h1>
    <p>Someone tried to create a Noticas account with this email address, which already has one.</p>
    <p>If it was you, sign in with your password instead. If you don’t remember it, choose <strong>Forgot password?</strong> on the sign-in screen.</p>
    ${open}
    <p>If it wasn’t you, you can ignore this email. Nothing about your account has changed.</p>
  </body>
</html>
`;
  const text = [
    'You already have an account',
    '',
    'Someone tried to create a Noticas account with this email address, which already has one.',
    '',
    'If it was you, sign in with your password instead. If you don’t remember it, choose Forgot password? on the sign-in screen.',
    ...(appUrl ? ['', `Open Noticas: ${appUrl}`] : []),
    '',
    'If it wasn’t you, you can ignore this email. Nothing about your account has changed.',
    '',
  ].join('\n');
  return { html, text };
}
