import { useEffect, useState } from 'react';
import { DocView } from './components/DocView';
import { Overview } from './components/Overview';
import { DOC_PAGES, findPage } from './pages';

/** `#deploys/whats-on-staging` → page `deploys`, section `deploys/whats-on-staging`. No page is the overview. */
interface Route {
  readonly page: string | undefined;
  readonly section: string | undefined;
}

const parseHash = (hash: string): Route => {
  const path = hash.replace(/^#/, '');
  const page = path.split('/')[0] ?? '';
  if (!findPage(page)) return { page: undefined, section: path || undefined };
  return { page, section: path.includes('/') ? path : undefined };
};

function useRoute(): Route {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const onChange = () => setHash(window.location.hash);
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return parseHash(hash);
}

function ThemeToggle() {
  const [theme, setTheme] = useState(() =>
    document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
  );
  const nextTheme = theme === 'dark' ? 'light' : 'dark';
  return (
    <button
      type="button"
      className="theme-toggle"
      aria-label={`Switch to ${nextTheme} mode`}
      title={`Switch to ${nextTheme} mode`}
      onClick={() => {
        const root = document.documentElement;
        root.dataset.theme = nextTheme;
        root.classList.toggle('dark', nextTheme === 'dark');
        root.style.colorScheme = nextTheme;
        setTheme(nextTheme);
        try {
          localStorage.setItem('billie-coop-theme', nextTheme);
        } catch {
          // Keep the switch working even when storage is unavailable.
        }
      }}
    >
      {nextTheme === 'light' ? 'Light' : 'Dark'}
    </button>
  );
}

const FIRST_PAGE = DOC_PAGES[0]?.id ?? '';

function NavBar({ route }: { route: Route }) {
  return (
    <header className="site-header">
      <div className="site-container site-header-inner">
        <a href="#overview" className="site-brand">
          <strong>charlotte</strong>
          <span>by Billie co-op</span>
        </a>
        <nav aria-label="Main navigation" className="site-nav">
          <a href="#overview" aria-current={route.page === undefined ? 'page' : undefined}>
            Overview
          </a>
          <a href={`#${FIRST_PAGE}`} aria-current={route.page ? 'page' : undefined}>
            Docs
          </a>
          <ThemeToggle />
        </nav>
      </div>
    </header>
  );
}

function Footer() {
  return (
    <footer className="site-container site-footer">
      <p>
        Made at <a href="https://github.com/billie-coop">Billie co-op</a> · Not released yet
      </p>
      <nav aria-label="Billie co-op projects">
        <a href="https://billie-coop.github.io/seaq/">seaq</a>
        <a href="https://billie-coop.github.io/serenity-now/">serenity-now</a>
        <a href="https://billie-coop.github.io/hereabouts/">hereabouts</a>
        <a href="https://billie-coop.github.io/space-elevator/">space-elevator</a>
        <a href="#overview" aria-current="true">
          charlotte
        </a>
      </nav>
    </footer>
  );
}

export function App() {
  const route = useRoute();

  return (
    <div className="site-shell">
      <button
        type="button"
        className="skip-link"
        onClick={() => {
          const main = document.getElementById('main-content');
          main?.focus();
          main?.scrollIntoView();
        }}
      >
        Skip to content
      </button>
      <NavBar route={route} />
      <main id="main-content" className="site-container site-main" tabIndex={-1}>
        {route.page ? (
          <DocView pageId={route.page} section={route.section} />
        ) : (
          <Overview section={route.section} />
        )}
      </main>
      <Footer />
    </div>
  );
}
