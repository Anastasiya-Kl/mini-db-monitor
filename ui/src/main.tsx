import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { clientFromEnv } from './supabase';
import './styles.css';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('index.html has no #root element');
}

const config = clientFromEnv(import.meta.env);

createRoot(rootElement).render(
  <StrictMode>{config.ok ? <App client={config.client} /> : <ConfigError missing={config.missing} />}</StrictMode>,
);

/** Shown instead of the app when the .env is incomplete: say exactly what is missing and where it goes. */
function ConfigError({ missing }: { missing: string[] }) {
  return (
    <main className="config-error">
      <div className="banner banner-danger" role="alert">
        <h1>Configuration missing</h1>
        <p>
          Set {missing.map((name, i) => (
            <span key={name}>
              {i > 0 ? ' and ' : ''}
              <code>{name}</code>
            </span>
          ))}{' '}
          in the <code>.env</code> file in the repository root (see <code>.env.example</code>), then restart{' '}
          <code>npm run dev</code>.
        </p>
      </div>
    </main>
  );
}
