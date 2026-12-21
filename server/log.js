// Minimal structured logger: one JSON line per event, easy to grep in any host.
const write = (level) => (msg, fields = {}) => {
  if (process.env.NODE_ENV === 'test' && level !== 'error') return;
  const line = JSON.stringify({ t: new Date().toISOString(), level, msg, ...fields });
  (level === 'error' ? console.error : console.log)(line);
};

export const log = { info: write('info'), warn: write('warn'), error: write('error') };
