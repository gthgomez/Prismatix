import { useCallback, useLayoutEffect, useRef, useState } from 'react';

type HistoryMode = 'closed' | 'floating' | 'pinned';
const canPin = () => window.innerWidth >= 900 && window.innerHeight >= 500;
const isDrawerEntry = () => window.history.state?.prismatixDrawer === true;

// A floating drawer is a navigation step on mobile. The browser may deliver
// the pop asynchronously, even after a rapid close and reopen.
function useDrawerHistory(mode: HistoryMode, setMode: (mode: HistoryMode) => void) {
  const pendingClose = useRef(false);
  useLayoutEffect(() => {
    function pushDrawer() {
      try {
        window.history.pushState({ ...window.history.state, prismatixDrawer: true }, '');
      } catch {
        // Restricted contexts and history throttling must not disable the drawer.
      }
    }
    const onPop = () => {
      if (pendingClose.current) {
        pendingClose.current = false;
        if (mode === 'floating' && !isDrawerEntry()) pushDrawer();
      } else if (isDrawerEntry()) setMode('floating');
      else if (mode === 'floating') setMode('closed');
    };
    window.addEventListener('popstate', onPop);
    if (mode === 'floating') {
      if (!isDrawerEntry() && !pendingClose.current) pushDrawer();
    } else if (isDrawerEntry() && !pendingClose.current) {
      pendingClose.current = true;
      window.history.back();
    }
    return () => window.removeEventListener('popstate', onPop);
  }, [mode, setMode]);
}

export function useChatWorkspace() {
  const [historyMode, setHistoryMode] = useState<HistoryMode>(() => isDrawerEntry() ? 'floating' : 'closed');
  useDrawerHistory(historyMode, setHistoryMode);
  const [wide, setWide] = useState(canPin);
  const [routingPanelOpen, setRoutingPanelOpen] = useState(false);
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const style = document.documentElement.style;
    const resize = () => {
      const zoomed = viewport && viewport.scale > 1;
      style.setProperty('--px-height', (zoomed ? window.innerHeight : viewport?.height ?? window.innerHeight) + 'px');
      style.setProperty('--px-top', (zoomed ? 0 : viewport?.offsetTop ?? 0) + 'px');
      setWide(canPin());
      if (!canPin()) setHistoryMode(mode => mode === 'pinned' ? 'closed' : mode);
    };
    resize();
    window.addEventListener('resize', resize);
    viewport?.addEventListener('resize', resize);
    viewport?.addEventListener('scroll', resize);
    return () => {
      window.removeEventListener('resize', resize);
      viewport?.removeEventListener('resize', resize);
      viewport?.removeEventListener('scroll', resize);
      style.removeProperty('--px-height');
      style.removeProperty('--px-top');
    };
  }, []);
  const handleSidebarToggle = useCallback(() => {
    setRoutingPanelOpen(false);
    setHistoryMode(mode => mode === 'closed' ? 'floating' : 'closed');
  }, []);
  const closeFloating = useCallback(() => setHistoryMode(mode => mode === 'pinned' ? mode : 'closed'), []);
  return {
    routingPanelOpen, setRoutingPanelOpen, handleSidebarToggle, closeFloating,
    sidebarOpen: historyMode !== 'closed', pinned: historyMode === 'pinned',
    closeHistory: () => setHistoryMode('closed'),
    togglePin: wide ? () => setHistoryMode(mode => mode === 'pinned' ? 'floating' : 'pinned') : undefined,
  };
}
