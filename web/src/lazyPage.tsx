import { Component, lazy, Suspense, type ComponentType, type ReactNode } from "react";

// 瘦身 (2026-11-13): pages only some visitors open (the 后台, the Q站 官网, the 合作伙伴's own pages) are loaded when they are
// opened, so a shop's customers no longer download them with the storefront. A release replaces the chunk files: a page opened
// before it then fails to load the next one ("Failed to fetch dynamically imported module"), so that reloads once to get the
// new release. A second failure in a row is a real one (offline): it shows 「页面没有加载出来」 with a 刷新 button.
const RELOAD_KEY = "sa-chunk-reload";

type ReloadWindow = {
  sessionStorage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  location: { reload(): void };
};

function flag(win: ReloadWindow, set?: boolean): string | null {
  try {
    if (set === undefined) return win.sessionStorage.getItem(RELOAD_KEY);
    if (set) win.sessionStorage.setItem(RELOAD_KEY, "1");
    else win.sessionStorage.removeItem(RELOAD_KEY);
  } catch {
    /* storage off (private mode): no reload guard, so never reload */
    return "1";
  }
  return null;
}

/** Load a page's code; when that fails the first time, reload the page once instead (the files changed under it). */
export function loadOrReloadOnce<T>(load: () => Promise<T>, win: ReloadWindow = window): Promise<T> {
  return load().then(
    (v) => {
      flag(win, false);
      return v;
    },
    (err: unknown) => {
      if (flag(win) === null) {
        flag(win, true);
        win.location.reload();
        return new Promise<never>(() => {});
      }
      throw err;
    },
  );
}

class LoadFailed extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="flex min-h-screen items-center justify-center px-6 text-center">
        <div>
          <p className="text-[15px]">页面没有加载出来，请检查网络后刷新。</p>
          <button type="button" onClick={() => window.location.reload()} className="mt-4 rounded-full border px-5 py-2 text-[14px]">刷新</button>
        </div>
      </main>
    );
  }
}

/** A page component whose code is loaded the first time it shows (nothing is drawn while it loads). */
export function lazyPage<P extends object>(load: () => Promise<ComponentType<P>>): ComponentType<P> {
  const Lazy = lazy(() => loadOrReloadOnce(load).then((C) => ({ default: C })));
  return function LazyPage(props: P) {
    return (
      <LoadFailed>
        <Suspense fallback={null}>
          <Lazy {...props} />
        </Suspense>
      </LoadFailed>
    );
  };
}
