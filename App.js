import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  AppState,
  FlatList,
  Pressable,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { registerRootComponent } from 'expo';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import * as Clipboard from 'expo-clipboard';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';

// ---------- constants ----------
const DIR = FileSystem.documentDirectory + 'downloads/';
const KEY_ITEMS = 'dm_items_v1';
const KEY_MAX = 'dm_max_v1';
const UA =
  'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36';

const C = {
  bg: '#EDF0F2',
  ink: '#101820',
  sub: '#5B6770',
  line: '#D2D8DD',
  cell: '#CBD3DA',
  blue: '#1747E8',
  amber: '#C98200',
  green: '#1E8E5A',
  red: '#C8382E',
  white: '#FFFFFF',
};

const CATS = {
  video: ['mp4', 'mkv', 'avi', 'mov', 'webm', '3gp', 'flv', 'm4v'],
  audio: ['mp3', 'm4a', 'wav', 'flac', 'ogg', 'aac', 'opus'],
  docs: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'epub'],
  apps: ['apk', 'xapk', 'apks'],
  archives: ['zip', 'rar', '7z', 'tar', 'gz'],
  images: ['jpg', 'jpeg', 'png', 'gif', 'webp'],
};
const CAT_LABEL = {
  video: 'فيديو',
  audio: 'صوت',
  docs: 'مستندات',
  apps: 'تطبيقات',
  archives: 'مضغوطات',
  images: 'صور',
  other: 'أخرى',
};
const MIME_EXT = {
  'video/mp4': 'mp4',
  'audio/mpeg': 'mp3',
  'application/pdf': 'pdf',
  'application/zip': 'zip',
  'application/vnd.android.package-archive': 'apk',
  'image/jpeg': 'jpg',
  'image/png': 'png',
};

// ---------- helpers ----------
const catOf = (name) => {
  const ext = (name.split('.').pop() || '').toLowerCase();
  for (const k of Object.keys(CATS)) if (CATS[k].includes(ext)) return k;
  return 'other';
};

const fmtBytes = (n) => {
  if (!n || n < 0) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i++;
  }
  return (i === 0 ? n.toFixed(0) : n.toFixed(n >= 100 ? 0 : 1)) + ' ' + u[i];
};

const fmtEta = (s) => {
  if (!isFinite(s) || s <= 0) return '—';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  if (h) return `${h} س ${m} د`;
  if (m) return `${m} د ${sec} ث`;
  return `${sec} ث`;
};

const safeName = (n) =>
  (n || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120) || 'file';

const nameFromUrl = (url) => {
  try {
    const last = url.split('#')[0].split('?')[0].split('/').filter(Boolean).pop() || '';
    return safeName(decodeURIComponent(last));
  } catch (e) {
    return 'file';
  }
};

const nameFromDisposition = (h) => {
  if (!h) return null;
  let m = /filename\*=UTF-8''([^;]+)/i.exec(h);
  if (m) {
    try {
      return safeName(decodeURIComponent(m[1]));
    } catch (e) {}
  }
  m = /filename="?([^";]+)"?/i.exec(h);
  return m ? safeName(m[1]) : null;
};

const probe = async (url) => {
  let name = nameFromUrl(url);
  let size = 0;
  let mime = '';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const r = await fetch(url, { method: 'HEAD', signal: ctrl.signal, headers: { 'User-Agent': UA } });
    const len = parseInt(r.headers.get('content-length') || '0', 10);
    if (len > 0) size = len;
    mime = (r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    name = nameFromDisposition(r.headers.get('content-disposition')) || name;
  } catch (e) {
    // some servers reject HEAD; fall back to the name from the link
  } finally {
    clearTimeout(timer);
  }
  if (!/\.[A-Za-z0-9]{2,5}$/.test(name) && MIME_EXT[mime]) name += '.' + MIME_EXT[mime];
  return { name, size };
};

const isUrl = (s) => /^https?:\/\/\S+$/i.test(s);

// ---------- UI pieces ----------
function SegBar({ value, color }) {
  const N = 24;
  const filled = Math.floor(value * N);
  return (
    <View style={s.seg}>
      {Array.from({ length: N }, (_, i) => (
        <View
          key={i}
          style={[
            s.cell,
            {
              backgroundColor:
                i < filled ? color : i === filled && value > 0 ? color + '88' : C.cell,
            },
          ]}
        />
      ))}
    </View>
  );
}

const Row = React.memo(function Row({ it, onPause, onResume, onRetry, onRemove, onOpen }) {
  const pct = it.size > 0 ? Math.min(1, it.received / it.size) : 0;
  const color =
    it.status === 'done'
      ? C.green
      : it.status === 'error'
      ? C.red
      : it.status === 'paused'
      ? C.amber
      : C.blue;

  let line;
  if (it.status === 'downloading') {
    const eta = it.speed > 0 && it.size > 0 ? (it.size - it.received) / it.speed : 0;
    line =
      it.size > 0
        ? `${Math.floor(pct * 100)}%، ${fmtBytes(it.speed)}/ث، متبقي ${fmtEta(eta)}`
        : `${fmtBytes(it.speed)}/ث`;
  } else if (it.status === 'queued') {
    line = 'في الانتظار';
  } else if (it.status === 'paused') {
    line = it.size > 0 ? `متوقف عند ${Math.floor(pct * 100)}%` : 'متوقف';
  } else if (it.status === 'done') {
    line = 'اكتمل التحميل';
  } else {
    line = it.error || 'فشل التحميل';
  }

  const Btn = ({ label, onPress, tint }) => (
    <Pressable onPress={onPress} hitSlop={8}>
      <Text style={[s.btn, { color: tint || C.ink }]}>{label}</Text>
    </Pressable>
  );

  return (
    <View style={s.row}>
      <View style={s.rowTop}>
        <Text style={s.name} numberOfLines={1}>
          {it.name}
        </Text>
        <Text style={s.cat}>{CAT_LABEL[it.cat] || CAT_LABEL.other}</Text>
      </View>
      <SegBar value={it.status === 'done' ? 1 : pct} color={color} />
      <View style={s.rowMid}>
        <Text style={[s.status, { color }]} numberOfLines={2}>
          {line}
        </Text>
        <Text style={s.size}>
          {it.size > 0 ? `${fmtBytes(it.received)} من ${fmtBytes(it.size)}` : fmtBytes(it.received)}
        </Text>
      </View>
      <View style={s.actions}>
        {(it.status === 'downloading' || it.status === 'queued') && (
          <Btn label="إيقاف" onPress={() => onPause(it)} tint={C.amber} />
        )}
        {it.status === 'paused' && <Btn label="استئناف" onPress={() => onResume(it)} tint={C.blue} />}
        {it.status === 'error' && <Btn label="إعادة المحاولة" onPress={() => onRetry(it)} tint={C.blue} />}
        {it.status === 'done' && <Btn label="فتح أو مشاركة" onPress={() => onOpen(it)} tint={C.green} />}
        <Btn label="حذف" onPress={() => onRemove(it)} tint={C.red} />
      </View>
    </View>
  );
});

// ---------- app ----------
function App() {
  const [items, setItems] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [maxActive, setMaxActive] = useState(2);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState('all');
  const tasks = useRef({});
  const lastClip = useRef('');
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const patch = useCallback((id, p) => {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...p } : it)));
  }, []);

  // load saved state
  useEffect(() => {
    (async () => {
      try {
        await FileSystem.makeDirectoryAsync(DIR, { intermediates: true });
      } catch (e) {}
      try {
        const raw = await AsyncStorage.getItem(KEY_ITEMS);
        if (raw) {
          const arr = JSON.parse(raw).map((it) =>
            it.status === 'downloading' || it.status === 'queued'
              ? { ...it, status: 'paused', speed: 0 }
              : it
          );
          setItems(arr);
        }
        const m = await AsyncStorage.getItem(KEY_MAX);
        if (m) setMaxActive(Math.min(5, Math.max(1, parseInt(m, 10) || 2)));
      } catch (e) {}
      setLoaded(true);
    })();
  }, []);

  // save state: on every status change, and every 2 seconds for progress
  const sig = items.map((i) => i.id + i.status).join('|');
  useEffect(() => {
    if (loaded) AsyncStorage.setItem(KEY_ITEMS, JSON.stringify(itemsRef.current)).catch(() => {});
  }, [sig, loaded]);
  useEffect(() => {
    if (!loaded) return undefined;
    const t = setInterval(() => {
      AsyncStorage.setItem(KEY_ITEMS, JSON.stringify(itemsRef.current)).catch(() => {});
    }, 2000);
    return () => clearInterval(t);
  }, [loaded]);
  useEffect(() => {
    if (loaded) AsyncStorage.setItem(KEY_MAX, String(maxActive)).catch(() => {});
  }, [maxActive, loaded]);

  // start one download
  const startTask = useCallback(
    async (item) => {
      const task = {
        stop: null,
        resumable: null,
        lastBytes: item.received || 0,
        lastTime: Date.now(),
        speed: 0,
      };
      tasks.current[item.id] = task;
      patch(item.id, { status: 'downloading', error: null, speed: 0 });

      const onProgress = (p) => {
        const now = Date.now();
        const dt = (now - task.lastTime) / 1000;
        if (dt < 0.5) return;
        const inst = (p.totalBytesWritten - task.lastBytes) / dt;
        task.speed = task.speed ? task.speed * 0.6 + inst * 0.4 : inst;
        task.lastBytes = p.totalBytesWritten;
        task.lastTime = now;
        const total = p.totalBytesExpectedToWrite > 0 ? p.totalBytesExpectedToWrite : item.size;
        patch(item.id, {
          received: p.totalBytesWritten,
          size: total || 0,
          speed: Math.max(task.speed, 0),
        });
      };

      const resumable = FileSystem.createDownloadResumable(
        item.url,
        item.path,
        { headers: { 'User-Agent': UA } },
        onProgress,
        item.resumeData || undefined
      );
      task.resumable = resumable;

      try {
        const res = item.resumeData ? await resumable.resumeAsync() : await resumable.downloadAsync();
        if (task.stop) return;
        if (!res || res.status < 200 || res.status >= 300) {
          throw new Error(res ? `رفض الخادم الطلب (${res.status})` : 'فشل التحميل');
        }
        const info = await FileSystem.getInfoAsync(res.uri);
        const finalSize = (info && info.size) || item.size;
        patch(item.id, {
          status: 'done',
          received: finalSize,
          size: finalSize,
          speed: 0,
          resumeData: null,
          uri: res.uri,
        });
      } catch (e) {
        if (task.stop) return;
        FileSystem.deleteAsync(item.path, { idempotent: true }).catch(() => {});
        patch(item.id, {
          status: 'error',
          error: String((e && e.message) || e),
          speed: 0,
          received: 0,
          resumeData: null,
        });
      } finally {
        if (tasks.current[item.id] === task) delete tasks.current[item.id];
      }
    },
    [patch]
  );

  // queue scheduler
  useEffect(() => {
    if (!loaded) return;
    let active = Object.keys(tasks.current).length;
    for (const it of items) {
      if (active >= maxActive) break;
      if (it.status === 'queued' && !tasks.current[it.id]) {
        startTask(it);
        active++;
      }
    }
  }, [items, maxActive, loaded, startTask]);

  // keep the screen awake while downloading (helps the download survive)
  const hasActive = items.some((i) => i.status === 'downloading');
  useEffect(() => {
    if (hasActive) {
      activateKeepAwakeAsync('dl').catch(() => {});
    } else {
      Promise.resolve(deactivateKeepAwake('dl')).catch(() => {});
    }
  }, [hasActive]);

  // offer a copied link
  const checkClip = useCallback(async () => {
    try {
      const t = ((await Clipboard.getStringAsync()) || '').trim();
      if (isUrl(t) && t !== lastClip.current) {
        lastClip.current = t;
        setUrl((prev) => prev || t);
      }
    } catch (e) {}
  }, []);
  useEffect(() => {
    checkClip();
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'active') checkClip();
    });
    return () => sub.remove();
  }, [checkClip]);

  // actions
  const add = async () => {
    const u = url.trim();
    if (!isUrl(u)) {
      Alert.alert('رابط غير صالح', 'الصق رابطاً يبدأ بـ http أو https.');
      return;
    }
    if (items.some((i) => i.url === u && i.status !== 'error')) {
      Alert.alert('الرابط مضاف', 'هذا الرابط موجود في القائمة.');
      return;
    }
    setBusy(true);
    try {
      const { name, size } = await probe(u);
      const id = String(Date.now()) + Math.floor(Math.random() * 1000);
      await FileSystem.makeDirectoryAsync(DIR + id + '/', { intermediates: true });
      const item = {
        id,
        url: u,
        name,
        size,
        received: 0,
        speed: 0,
        status: 'queued',
        cat: catOf(name),
        path: DIR + id + '/' + encodeURIComponent(name),
        resumeData: null,
        error: null,
        uri: null,
      };
      setItems((prev) => [...prev, item]);
      setUrl('');
    } catch (e) {
      Alert.alert('تعذرت الإضافة', String((e && e.message) || e));
    }
    setBusy(false);
  };

  const pause = useCallback(
    async (it) => {
      const t = tasks.current[it.id];
      if (!t) {
        patch(it.id, { status: 'paused', speed: 0 });
        return;
      }
      t.stop = 'pause';
      delete tasks.current[it.id];
      try {
        const st = await t.resumable.pauseAsync();
        patch(it.id, { status: 'paused', speed: 0, resumeData: (st && st.resumeData) || null });
      } catch (e) {
        patch(it.id, { status: 'paused', speed: 0 });
      }
    },
    [patch]
  );

  const resume = useCallback((it) => patch(it.id, { status: 'queued', error: null }), [patch]);

  const retry = useCallback(
    (it) => patch(it.id, { status: 'queued', error: null, received: 0, resumeData: null }),
    [patch]
  );

  const remove = useCallback((it) => {
    Alert.alert(
      'حذف',
      it.status === 'done' ? 'حذف الملف من الجهاز؟' : 'إلغاء التحميل وحذف الملف الجزئي؟',
      [
        { text: 'رجوع', style: 'cancel' },
        {
          text: 'حذف',
          style: 'destructive',
          onPress: async () => {
            const t = tasks.current[it.id];
            if (t) {
              t.stop = 'cancel';
              delete tasks.current[it.id];
              try {
                await t.resumable.cancelAsync();
              } catch (e) {}
            }
            FileSystem.deleteAsync(DIR + it.id + '/', { idempotent: true }).catch(() => {});
            setItems((prev) => prev.filter((x) => x.id !== it.id));
          },
        },
      ]
    );
  }, []);

  const open = useCallback(async (it) => {
    try {
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(it.uri || it.path, { dialogTitle: it.name });
      } else {
        Alert.alert('غير متاح', 'المشاركة غير متاحة على هذا الجهاز.');
      }
    } catch (e) {
      Alert.alert('تعذر الفتح', String((e && e.message) || e));
    }
  }, []);

  const paste = async () => {
    try {
      const t = ((await Clipboard.getStringAsync()) || '').trim();
      if (t) setUrl(t);
    } catch (e) {}
  };

  const shown = useMemo(() => {
    const list = items.filter((i) =>
      tab === 'all' ? true : tab === 'done' ? i.status === 'done' : i.status !== 'done'
    );
    return list.slice().reverse();
  }, [items, tab]);

  const totalSpeed = items.reduce((a, i) => a + (i.status === 'downloading' ? i.speed : 0), 0);

  const header = (
    <View style={s.head}>
      <Text style={s.title}>مدير التحميلات</Text>
      <Text style={s.sub}>
        {hasActive ? `السرعة الآن: ${fmtBytes(totalSpeed)}/ث` : `${items.length} ملف في القائمة`}
      </Text>

      <View style={s.inputRow}>
        <TextInput
          style={s.input}
          value={url}
          onChangeText={setUrl}
          placeholder="https://example.com/file.zip"
          placeholderTextColor={C.sub}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
        />
        <Pressable onPress={paste} hitSlop={8}>
          <Text style={s.paste}>لصق</Text>
        </Pressable>
      </View>
      <Pressable style={[s.add, busy && { opacity: 0.6 }]} disabled={busy} onPress={add}>
        <Text style={s.addTxt}>{busy ? 'جارٍ فحص الرابط…' : 'إضافة التحميل'}</Text>
      </Pressable>

      <View style={s.stepRow}>
        <Text style={s.stepLabel}>التحميلات المتزامنة</Text>
        <View style={s.stepper}>
          <Pressable style={s.stepBtn} onPress={() => setMaxActive((m) => Math.max(1, m - 1))}>
            <Text style={s.stepTxt}>−</Text>
          </Pressable>
          <Text style={s.stepNum}>{maxActive}</Text>
          <Pressable style={s.stepBtn} onPress={() => setMaxActive((m) => Math.min(5, m + 1))}>
            <Text style={s.stepTxt}>+</Text>
          </Pressable>
        </View>
      </View>

      <View style={s.tabs}>
        {[
          ['all', 'الكل'],
          ['active', 'غير المكتملة'],
          ['done', 'المكتملة'],
        ].map(([k, label]) => (
          <Pressable key={k} onPress={() => setTab(k)} style={[s.tab, tab === k && s.tabOn]}>
            <Text style={[s.tabTxt, tab === k && s.tabTxtOn]}>{label}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );

  return (
    <SafeAreaView style={s.root}>
      <StatusBar barStyle="dark-content" backgroundColor={C.bg} />
      <FlatList
        data={shown}
        keyExtractor={(it) => it.id}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={header}
        ItemSeparatorComponent={() => <View style={s.sep} />}
        ListEmptyComponent={
          <Text style={s.empty}>لا توجد تحميلات هنا بعد. الصق رابط ملف بالأعلى ثم اضغط «إضافة التحميل».</Text>
        }
        renderItem={({ item }) => (
          <Row
            it={item}
            onPause={pause}
            onResume={resume}
            onRetry={retry}
            onRemove={remove}
            onOpen={open}
          />
        )}
        contentContainerStyle={{ paddingBottom: 40 }}
      />
    </SafeAreaView>
  );
}

function Root() {
  return (
    <SafeAreaProvider>
      <App />
    </SafeAreaProvider>
  );
}

registerRootComponent(Root);
// ---------- styles ----------
const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg, direction: 'rtl' },
  head: { paddingHorizontal: 20, paddingTop: 18, paddingBottom: 6 },
  title: { fontSize: 30, fontWeight: '800', color: C.ink },
  sub: { fontSize: 14, color: C.sub, marginTop: 4, marginBottom: 16 },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: 2,
    borderBottomColor: C.ink,
  },
  input: {
    flex: 1,
    fontSize: 16,
    color: C.ink,
    paddingVertical: 10,
    textAlign: 'left',
    writingDirection: 'ltr',
  },
  paste: { fontSize: 15, fontWeight: '700', color: C.blue, paddingHorizontal: 8 },
  add: {
    backgroundColor: C.blue,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 14,
    borderRadius: 4,
  },
  addTxt: { color: C.white, fontSize: 16, fontWeight: '700' },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 18,
  },
  stepLabel: { fontSize: 14, color: C.sub },
  stepper: { flexDirection: 'row', alignItems: 'center', direction: 'ltr' },
  stepBtn: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: C.ink,
    borderRadius: 4,
  },
  stepTxt: { fontSize: 20, color: C.ink, lineHeight: 24 },
  stepNum: { width: 36, textAlign: 'center', fontSize: 17, fontWeight: '700', color: C.ink },
  tabs: { flexDirection: 'row', marginTop: 22, borderBottomWidth: 1, borderBottomColor: C.line },
  tab: { paddingVertical: 10, marginEnd: 22, borderBottomWidth: 3, borderBottomColor: 'transparent' },
  tabOn: { borderBottomColor: C.ink },
  tabTxt: { fontSize: 15, color: C.sub },
  tabTxtOn: { color: C.ink, fontWeight: '800' },
  row: { paddingHorizontal: 20, paddingVertical: 16 },
  rowTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  name: { flex: 1, fontSize: 16, fontWeight: '700', color: C.ink, textAlign: 'left', writingDirection: 'ltr' },
  cat: { fontSize: 13, color: C.sub, marginStart: 12 },
  seg: { flexDirection: 'row', gap: 3, marginTop: 10, direction: 'ltr' },
  cell: { flex: 1, height: 12, borderRadius: 2 },
  rowMid: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginTop: 8,
  },
  status: { flex: 1, fontSize: 13, fontWeight: '600' },
  size: { fontSize: 13, color: C.sub, marginStart: 10 },
  actions: { flexDirection: 'row', gap: 22, marginTop: 12 },
  btn: { fontSize: 14, fontWeight: '700' },
  sep: { height: 1, backgroundColor: C.line, marginHorizontal: 20 },
  empty: { textAlign: 'center', color: C.sub, fontSize: 15, marginTop: 40, paddingHorizontal: 40, lineHeight: 24 },
});
