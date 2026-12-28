import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * The page a new person starts from.
 *
 * The farm over https is unreachable for someone who doesn't yet have the
 * certificate — and the certificate lives on the farm. Without this small http
 * server you'd have to distribute the file by hand and explain to each person
 * what to do with it.
 *
 * So: you send a single address and nothing else. Whoever already has the
 * certificate is redirected straight to the farm and never sees this page.
 * Whoever doesn't — downloads the file and sees the steps for their system.
 *
 * The server only comes up when the farm is running over https. Without a
 * certificate there is nothing to hand out.
 */

/** The CA sits next to the farm certificate — that's where `ops/cert.sh` leaves it. */
export function caPath(certPath: string): string {
  return join(dirname(certPath), 'ca.crt');
}

/** The farm address, built from whatever host the visitor arrived on. */
export function farmUrl(hostHeader: string | undefined, portApi: number): string {
  // Host only, without the helper port — otherwise we'd send the person back here.
  const host = (hostHeader ?? 'localhost').split(':')[0];
  return `https://${host}:${portApi}`;
}

const STEPS = {
  pl: [
    ['macOS', 'Dwuklik w pobrany plik, w Pęku kluczy ustaw „Zawsze ufaj”.'],
    ['Windows', 'Dwuklik, „Zainstaluj certyfikat” → „Zaufane główne urzędy certyfikacji”.'],
  ],
  en: [
    ['macOS', 'Double-click the file, then set “Always Trust” in Keychain Access.'],
    ['Windows', 'Double-click, “Install Certificate” → “Trusted Root Certification Authorities”.'],
  ],
} as const;

const TEXTS = {
  pl: {
    title: 'Dostęp do farmy telefonów',
    intro:
      'Farma działa po szyfrowanym połączeniu. Żeby przeglądarka pokazała obraz telefonu, musi raz poznać certyfikat tej farmy — inaczej zablokuje podgląd.',
    download: 'Pobierz certyfikat',
    then: 'Po zainstalowaniu wejdź na farmę:',
    once: 'To jedna operacja na urządzenie. Potem już nic — wchodzisz na adres i korzystasz.',
  },
  en: {
    title: 'Access to the device farm',
    intro:
      'The farm runs over an encrypted connection. For the browser to show the phone screen, it has to learn this farm’s certificate once — otherwise it blocks the preview.',
    download: 'Download the certificate',
    then: 'After installing it, open the farm:',
    once: 'This is a one-time step per device. After that you just open the address and use it.',
  },
} as const;

export function renderHelpPage(address: string, language: 'pl' | 'en'): string {
  const t = TEXTS[language];
  const steps = STEPS[language]
    .map(([system, description]) => `<li><b>${system}</b><br>${description}</li>`)
    .join('\n');

  return `<!doctype html>
<html lang="${language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${t.title}</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 0; background: #1B1F3B; color: #fff;
         display: flex; justify-content: center; padding: 2rem 1rem; }
  main { max-width: 34rem; }
  h1 { font-size: 1.4rem; margin: 0 0 1rem; }
  p { line-height: 1.5; color: #d8d9e6; }
  a.button { display: inline-block; background: #DC0032; color: #fff; text-decoration: none;
               padding: .7rem 1.2rem; border-radius: .6rem; font-weight: 600; margin: .5rem 0 1.5rem; }
  ol { padding-left: 1.2rem; }
  li { margin-bottom: .9rem; line-height: 1.45; color: #d8d9e6; }
  code { background: rgba(255,255,255,.1); padding: .15rem .4rem; border-radius: .3rem; }
</style>
</head>
<body>
<main>
  <h1>${t.title}</h1>
  <p>${t.intro}</p>
  <a class="button" href="/ca.crt" download="mobiledevicefarm-ca.crt">${t.download}</a>
  <ol>
${steps}
  </ol>
  <p>${t.then} <a href="${address}" style="color:#fff">${address}</a></p>
  <p>${t.once}</p>
</main>
</body>
</html>`;
}

export interface CertHelperOptions {
  port: number;
  portApi: number;
  certPath: string;
  log: { info: (o: unknown, m?: string) => void; warn: (o: unknown, m?: string) => void };
}

export function startCertHelper(options: CertHelperOptions) {
  const caFile = caPath(options.certPath);
  if (!existsSync(caFile)) {
    options.log.warn(
      { caFile },
      'No CA file next to the certificate — the certificate page will not start'
    );
    return null;
  }

  const server = createServer((req, res) => {
    const address = farmUrl(req.headers.host, options.portApi);

    if (req.url === '/ca.crt') {
      // The content type matters: it's how Android recognizes this as a
      // certificate and offers to install it instead of saving to downloads.
      res.writeHead(200, {
        'content-type': 'application/x-x509-ca-cert',
        'content-disposition': 'attachment; filename="mobiledevicefarm-ca.crt"',
      });
      res.end(readFileSync(caFile));
      return;
    }

    if (req.url === '/' || req.url === '/index.html') {
      const language = (req.headers['accept-language'] ?? '').toLowerCase().startsWith('pl')
        ? 'pl'
        : 'en';
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(renderHelpPage(address, language));
      return;
    }

    // Any other address is someone who landed here out of habit — send them to the farm.
    res.writeHead(302, { location: address + (req.url ?? '') });
    res.end();
  });

  // The certificate page is an extra: a busy port (e.g. the previous server still
  // shutting down) must not take the farm API down with it.
  server.on('error', (err) => {
    options.log.warn({ port: options.port, err: err.message }, 'Certificate page did not start');
  });

  server.listen(options.port, () => {
    options.log.info(
      { port: options.port },
      'Certificate page — send this address to anyone who needs to start using the farm'
    );
  });

  return server;
}
