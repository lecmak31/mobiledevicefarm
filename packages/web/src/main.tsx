import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.js';
// Self-hosted webfonts (no runtime CDN — the farm runs on a LAN). Each weight
// file carries latin + latin-ext, so Polish diacritics render. Hanken Grotesk
// is the UI face; Bricolage Grotesque is the display face (wordmark, headings).
import '@fontsource/hanken-grotesk/400.css';
import '@fontsource/hanken-grotesk/500.css';
import '@fontsource/hanken-grotesk/600.css';
import '@fontsource/hanken-grotesk/700.css';
import '@fontsource/bricolage-grotesque/600.css';
import '@fontsource/bricolage-grotesque/700.css';
import '@fontsource/bricolage-grotesque/800.css';
import './styles/app.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
