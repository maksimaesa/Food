import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

// Avoid a stale PWA worker serving outdated Vite assets in AI Studio's dev preview.
if (import.meta.env.PROD) {
  registerSW({ immediate: true });
} else if ('serviceWorker' in navigator) {
  void navigator.serviceWorker.getRegistrations().then((registrations) =>
    Promise.all(registrations.map((registration) => registration.unregister()))
  );
  void caches.keys().then((keys) =>
    Promise.all(
      keys
        .filter((key) => /workbox|precache/i.test(key))
        .map((key) => caches.delete(key))
    )
  );
}

createRoot(document.getElementById('root')!).render(<App />);
