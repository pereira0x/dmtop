import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, useInput, useStdout } from 'ink';
import type { Chat, Thread } from './brave.js';
import type { Graphics } from './graphics.js';
import type { Message } from './instagram.js';
import { edit, empty, wheel } from './text.js';
import { composer, history, photoView, picker, timeline } from './view.js';

interface AppProps {
  list(): Promise<Thread[]>;
  demo: boolean;
  display?: Graphics;
}

function useSize() {
  const { stdout } = useStdout();
  const measure = () => ({ w: stdout.columns || 80, h: stdout.rows || 24 });
  const [size, set] = useState(measure);
  useEffect(() => {
    const resize = () => set(measure());
    stdout.on('resize', resize);
    return () => { stdout.off('resize', resize); };
  }, [stdout]);
  return { ...size, small: size.w < 28 || size.h < 10 };
}

export function App({ list, demo, display }: AppProps) {
  const size = useSize();
  const [tabs, setTabs] = useState<Thread[]>([]);
  const [{ index, selected }, choose] = useState<{ index: number; selected?: Thread }>({ index: 0 });
  const [refresh, rescan] = useState(0);
  const [busy, setBusy] = useState(true);
  const [note, setNote] = useState(demo ? 'Loading demo…' : 'Connecting to Brave…');

  useEffect(() => {
    if (selected) return;
    let live = true;
    setBusy(true);
    setNote(demo ? 'Loading demo…' : 'Approve the connection in Brave if prompted.');
    list().then(result => {
      if (!live) return;
      setTabs(result);
      choose({ index: 0 });
      setNote('');
    }).catch((error: unknown) => {
      if (live) setNote(error instanceof Error ? error.message : 'Couldn’t load conversations.');
    }).finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [list, selected, refresh]);

  // Keep the key handler on the latest committed selection and draft, even
  // between a render and Ink renewing its input subscription.
  useInput(useEffectEvent((input, key) => {
    if (selected || busy || size.small) return;
    if (input === 'r') rescan(n => n + 1);
    if (!tabs.length || note) return;
    // Ink can deliver several arrows and Enter in one read.
    choose(state => {
      if (state.selected) return state;
      const i = state.index;
      if (key.return) return { index: i, selected: tabs[i] };
      if (key.downArrow || input === 'j') return { index: (i + 1) % tabs.length };
      if (key.upArrow || input === 'k') return { index: (i + tabs.length - 1) % tabs.length };
      const step = wheel(input) ?? (key.pageDown ? 1 : key.pageUp ? -1 : 0) * (size.h - 6);
      return step ? { index: Math.max(0, Math.min(tabs.length - 1, i + step)) } : state;
    });
  }), { isActive: !selected });

  if (selected) return <Conversation {...size} tab={selected} demo={demo} display={display} back={() => choose({ index: 0 })} />;
  if (size.small) return <Text>Resize to 28×10</Text>;
  return <Box height={size.h} alignItems="center" justifyContent="center">
    <Text>{picker(Math.min(76, size.w), size.h, tabs, index, demo, note).join('\n')}</Text>
  </Box>;
}

type ChatProps = ReturnType<typeof useSize> & { tab: Thread; demo: boolean; display?: Graphics; back(): void };

function Conversation({ w, h, small, tab, demo, display, back }: ChatProps) {
  const { stdout } = useStdout();
  const [messages, setMessages] = useState<Message[]>([]);
  const [chat, setChat] = useState<Chat>();
  const [lost, setLost] = useState(false);
  const [draft, setDraft] = useState(empty);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [anchor, setAnchor] = useState<{ key: string; above: number }>();
  const [loading, setLoading] = useState(false);
  const [requested, setRequested] = useState<number>();
  const [photoId, setPhotoId] = useState<number>();
  const [fetching, setFetching] = useState<number>();
  const [attempted, setAttempted] = useState(new Set<number>());
  const openingPhoto = useRef(false);
  const pasting = useRef(false);

  useEffect(() => {
    let live = true;
    const opened = tab.open(update => {
      if (!live) return;
      if (update === null) {
        setLost(true);
        setPhotoId(undefined);
        setMessages(old => old.map(m => m.photos ? { ...m, photos: m.photos.map(({ id }) => ({ id })) } : m));
      } else setMessages(update);
    });
    opened.then(session => { if (live) setChat(session); }).catch(reason => {
      if (!live) return;
      if (reason?.name === 'SelectionError') setError(reason.message);
      setLost(true);
    });
    return () => {
      live = false;
      void opened.then(session => session.close()).catch(() => {});
    };
  }, [tab]);

  // Only ring for updates committed to the open chat. Late callbacks after
  // Esc and changes to the draft or scroll position must stay quiet.
  useLayoutEffect(() => {
    if (!lost && messages.some(m => m.arrived)) stdout.write('\x07');
  }, [stdout, messages, lost]);

  const person = chat?.identity ?? tab;
  const thumbnailRows = Math.max(2, Math.min(6, Math.floor((h - 5) / 2)));
  const lines = useMemo(() => timeline(Math.max(28, w), person.name, messages, thumbnailRows),
    [w, person.name, messages, thumbnailRows]);
  const photos = useMemo(() => messages.flatMap(m => m.photos ?? []), [messages]);
  const viewing = photoId !== undefined;
  const photoIndex = photos.findIndex(p => p.id === photoId);
  const preview = photos[photoIndex]?.preview;
  useLayoutEffect(() => {
    openingPhoto.current = false;
    if (preview && !small) return display?.show(preview, w, h);
  }, [display, photoId, preview, small, w, h]);
  const notice = error || (lost ? 'Chat unavailable. Esc to reselect.' : !chat ? 'Checking conversation…' : '');
  const reply = composer(Math.max(28, w), draft, busy, notice, !!chat && !lost, !lost && !!photos.length);
  const height = Math.max(1, h - reply.length - 2);
  const latest = Math.max(0, lines.length - height);
  function position(at: typeof anchor) {
    if (!at) return latest;
    let index = lines.findIndex(r => r.key === at.key);
    // A wider window can rewrap away a continuation line.
    if (index < 0) {
      const prefix = at.key.split('/')[0] + '/';
      index = lines.findIndex(r => r.key.startsWith(prefix));
    }
    return Math.min(latest, Math.max(0, index) - at.above);
  }
  const start = Math.max(0, position(anchor));
  const oldest = messages[0]?.id;
  const visible = useMemo(() => new Set(lines.slice(start, start + height).map(line => line.photo)),
    [lines, start, height]);
  const onScreen = photos.filter(p => visible.has(p.id));
  const candidates = viewing ? photos.filter(p => p.id === photoId) : onScreen;
  const wanted = candidates.filter(p => !p.preview && !attempted.has(p.id)).at(-1)?.id;

  function retryPhoto(id?: number) {
    if (id === undefined) return;
    setAttempted(previous => {
      if (!previous.has(id)) return previous;
      const next = new Set(previous);
      next.delete(id);
      return next;
    });
  }
  useEffect(() => { retryPhoto(photoId); }, [photoId]);
  // Don't retry a covered photo on every redraw. Once it leaves the screen,
  // allow another attempt when the user returns, including after cache eviction.
  useEffect(() => {
    setAttempted(previous => {
      const keep = [...previous].filter(id => id === photoId || visible.has(id));
      return keep.length === previous.size ? previous : new Set(keep);
    });
  }, [visible, photoId]);

  // Both operations move the same browser viewport. Load what the user is
  // looking at first, then fill the terminal with older conversation rows.
  useEffect(() => {
    if (!chat || lost || small || busy || loading || fetching !== undefined) return;
    if (wanted !== undefined && chat.loadPhoto) {
      setFetching(wanted);
      void chat.loadPhoto(wanted).catch(() => false).finally(() => {
        setAttempted(previous => new Set(previous).add(wanted));
        setFetching(undefined);
      });
      return;
    }
    if (!chat.older || viewing || oldest === undefined || start >= 4 || requested === oldest) return;
    setRequested(oldest);
    setLoading(true);
    void chat.older().finally(() => setLoading(false));
  }, [chat, lost, small, busy, viewing, loading, oldest, start, requested, fetching, wanted]);

  function scroll(delta: number) {
    // Let an explicit scroll retry at the boundary after a slow page load.
    if (delta < 0 && !start && !loading) setRequested(undefined);
    setAnchor(previous => {
      const top = position(previous);
      const next = (delta > 0 ? Math.max(0, top) : top) + delta;
      const line = lines[Math.max(0, next)];
      if (!line || next >= latest) return undefined;
      // Remember up to one page of scroll input while waiting for history.
      return { key: line.key, above: Math.min(height, Math.max(0, -next)) };
    });
  }

  async function send() {
    const text = (draft.left + draft.right).trim();
    if (!text || !chat || lost || busy) return;
    setBusy(true);
    setError('');
    const issue = await chat.send(text).catch(() => 'Send unconfirmed. Check Brave.');
    if (issue) setError(issue);
    else {
      setDraft(empty);
      setAnchor(undefined);
    }
    setBusy(false);
  }

  useInput(useEffectEvent((input, key) => {
    if (input === '[200~' || input === '[201~') {
      pasting.current = input === '[200~';
      return;
    }
    if (small || busy || openingPhoto.current || key.eventType === 'release') return;
    if (viewing) {
      if (pasting.current) return;
      if (key.tab || key.escape || input === 'q') return setPhotoId(undefined);
      if (input === 'r' && !preview) return retryPhoto(photoId);
      const step = key.leftArrow || key.upArrow ? -1 : key.rightArrow || key.downArrow ? 1 : wheel(input);
      if (step && photos.length) setPhotoId(id => {
        const index = photos.findIndex(p => p.id === id);
        return photos[(index + step + photos.length) % photos.length].id;
      });
      return;
    }
    if (!pasting.current) {
      if (key.tab && !lost && photos.length) {
        // Enter can arrive in the same read as Tab, before React commits the viewer.
        openingPhoto.current = true;
        return setPhotoId(onScreen.at(-1)?.id ?? photos.at(-1)?.id);
      }
      const ticks = wheel(input);
      if (ticks !== undefined) {
        if (ticks) scroll(ticks * 3);
        return;
      }
      if (key.escape) return back();
      if (key.upArrow) return scroll(-1);
      if (key.downArrow) return scroll(1);
      if (key.pageUp) return scroll(-height);
      if (key.pageDown) return scroll(height);
      if (key.end && anchor) return setAnchor(undefined);
      if (key.return) {
        if (!key.meta && !key.ctrl && !key.shift && key.eventType !== 'repeat') void send();
        return;
      }
    }
    if (!chat || lost) return;
    setError('');
    setDraft(old => edit(old, input, key));
  }));

  if (small) return <Text>Resize to 28×10</Text>;
  if (viewing) {
    const pending = fetching === photoId || wanted === photoId;
    return <Text>{photoView(w, h, preview, photoIndex, photos.length, !!display, pending).join('\n')}</Text>;
  }
  const view = history(w, height, person, demo, messages.length, lines, start, !!chat && !lost, loading, fetching !== undefined);
  return <Text>{[...view, ...reply].join('\n')}</Text>;
}
