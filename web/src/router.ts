/**
 * Three routes on the History API (no router dependency): /build, /runs, /runs/:runId.
 * The URL is the shareable state; F5 restores the same view.
 */
import { useEffect, useState } from 'react';

export type Route = { name: 'root' } | { name: 'build' } | { name: 'runs' } | { name: 'run'; runId: string };

export function parse(pathname: string): Route {
  const p = pathname.replace(/\/+$/, '');
  if (p === '' || p === '/') return { name: 'root' };
  if (p === '/build') return { name: 'build' };
  if (p === '/runs') return { name: 'runs' };
  const m = p.match(/^\/runs\/([^/]+)$/);
  if (m) return { name: 'run', runId: decodeURIComponent(m[1]!) };
  return { name: 'root' };
}

export const hrefFor = (r: Route): string => (r.name === 'run' ? `/runs/${encodeURIComponent(r.runId)}` : r.name === 'root' ? '/' : `/${r.name}`);

const EVT = 'stepledger:navigate';

export function navigate(to: string, opts: { replace?: boolean } = {}): void {
  if (to === window.location.pathname) return;
  if (opts.replace) window.history.replaceState(null, '', to);
  else window.history.pushState(null, '', to);
  window.dispatchEvent(new Event(EVT));
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parse(window.location.pathname));
  useEffect(() => {
    const on = () => setRoute(parse(window.location.pathname));
    window.addEventListener('popstate', on);
    window.addEventListener(EVT, on);
    return () => {
      window.removeEventListener('popstate', on);
      window.removeEventListener(EVT, on);
    };
  }, []);
  return route;
}

/** An internal link: real <a href> (middle-click works), client-side navigation on plain click. */
export function onLinkClick(e: React.MouseEvent<HTMLAnchorElement>, to: string): void {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  navigate(to);
}
