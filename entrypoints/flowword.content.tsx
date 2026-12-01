import { createRoot, type Root } from 'react-dom/client';
import { browser, type Browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { createShadowRootUi } from 'wxt/utils/content-script-ui/shadow-root';
import { YouTubeSubtitleAdapter, YouTubeVideoController, videoKey, readVisibleYouTubeCaption } from '../src/adapters/youtube';
import { GenericSubtitleAdapter, GenericVideoController } from '../src/adapters/generic';
import { createDomReplayBoundary, latestObservedRange, prefetchItems, readTrackSegments, selectEnglishTrack, subtitleTimeline, type PrefetchItem } from '../src/adapters/html5-subtitles';
import { InteractionController } from '../src/core/interaction-controller';
import { ReplayController } from '../src/core/replay-controller';
import { IntensiveListeningController } from '../src/core/intensive-listening';
import { ReconcileScheduler } from '../src/core/reconcile-scheduler';
import { normalizeReplaySource, sourceMatches } from '../src/core/source-replay';
import { assembleSentence, normalizeText, sentenceRange } from '../src/core/sentence';
import { analyzeVocabulary } from '../src/core/vocabulary';
import { getCuratedMeaning } from '../src/core/curated-meanings';
import { enrichLearning, requestLearningMessage } from '../src/services/learning';
import type { PageStatus, SubtitlePort, SubtitleSnapshot } from '../src/core/types';
import { readSettings, DEFAULT_SELECTION, STORAGE, writeAppearance, writeSetting } from '../src/storage/settings';
import { readScope, scopeAllows } from '../src/storage/site-scope';
import { FloatingApp } from '../src/ui/FloatingApp';
import { createPageReader } from '../src/ui/page-reader';
import { SelectionApp } from '../src/ui/SelectionApp';
import '../src/ui/floating.css';
import '../src/ui/selection.css';

export default defineContentScript({
  registration: 'runtime',   // 不设置 matches，避免 WXT 把全站匹配自动升级为必选权限
  runAt: 'document_idle',
  cssInjectionMode: 'manual',
  // main 意为内容脚本启动入口，ctx 管理当前注入会话的监听和清理
  // 仅在 YouTube 静态注入或已授权站动态注册后运行，不在子框架中读取字幕
  async main(ctx) {
    if (window.top !== window) return;   // 跨域 iframe 播放器需要后续专用适配，不读取其他框架
    let settings = await readSettings();
    settings.enabled = settings.enabled && scopeAllows(await readScope(), location.href);
    let settingsRevision = 0;
    if (ctx.isInvalid) return;
    const youtube = location.hostname === 'www.youtube.com';
    const videos = youtube ? new YouTubeVideoController() : new GenericVideoController();
    const subtitles = videos instanceof YouTubeVideoController ? new YouTubeSubtitleAdapter(videos) : new GenericSubtitleAdapter(videos);
    // pageKey 意为统一读取视频身份，无参数，挂载与换页时重复调用
    // 保留 YouTube 标准 watch 限制，其他站使用唯一主视频身份
    const pageKey = () => videos instanceof GenericVideoController ? videos.key() : videoKey();
    const replay = new ReplayController();
    const reader = createPageReader();
    const intensive = new IntensiveListeningController(replay);
    let following = false;
    let followOwnPlay: HTMLVideoElement | null = null;
    let lastFollow = '';
    let provider: { mode?: string; model?: string; prefetch?: boolean } = {};
    let providerRevision = 0;
    let prefetchRevision = 0;
    let prefetchPending = false;
    let lastPrefetch = 0;
    let stableCaption = '';
    let stableSince = 0;
    const attemptedPrefetch = new Map<string, { attempts: number; nextAt: number; complete: boolean }>();
    let prefetchAbort: AbortController | undefined;

    // nearbySnapshot 意为裁剪真实邻近字幕，snapshot 是平台适配器捕获结果
    // YouTube 原生轨道补入已加载下句，DOM 不补造未来，最终只留下少量邻近片段
    function nearbySnapshot(snapshot: SubtitleSnapshot): SubtitleSnapshot {
      const video = videos.current();
      const source = snapshot.selected.source;
      const available = video && source !== 'youtube-dom' ? readTrackSegments(selectEnglishTrack(video), source) : snapshot.segments;
      const nearby = available.filter((item) => item.source === source && item.start <= snapshot.selected.end + 30
        && item.end >= snapshot.selected.start - 30)
        .sort((left, right) => Math.abs(left.start - snapshot.selected.start) - Math.abs(right.start - snapshot.selected.start));
      const segments = [snapshot.selected]; let characters = snapshot.selected.text.length;
      for (const item of nearby) {
        if (item.start === snapshot.selected.start && item.text === snapshot.selected.text) continue;
        if (segments.length >= 80 || characters + item.text.length > 8000) break;
        segments.push(item); characters += item.text.length;
      }
      return { ...snapshot, segments: segments.sort((left, right) => left.start - right.start) };
    }   // 只保留当前附近的真实字幕，不缓存或上传完整视频轨道

    const subtitlePort: SubtitlePort = {
      capture: (handle, offset) => nearbySnapshot(subtitles.capture(handle, offset)),
      previous: (context) => nearbySnapshot(subtitles.previous(context)),
    };
    const controller = new InteractionController(videos, subtitlePort, async (snapshot) => {
      const context = assembleSentence(snapshot);
      const current = await readSettings();
      const candidates = analyzeVocabulary(context.text).map((candidate) => ({ ...candidate,
        meaning: candidate.meaning ?? getCuratedMeaning(candidate.lemma)?.meaning }));   // 核验通用义可离线显示，不自动判断当前词性
      return { ...context, learning: { status: current.onlineTranslation ? 'loading' : 'disabled', candidates, timeline: subtitleTimeline(snapshot, context) } };
    }, 2500, enrichLearning);
    let root: Root | undefined;
    let selectionRoot: Root | undefined;
    let selectionMounted = false;
    let selectionPageUrl = location.href;
    let selectionPanel: { view: 'provider' | 'book' | 'scope'; revision: number } | undefined;
    let mounted = false;
    let currentVideoKey = pageKey();
    let sourceReadyKey = '';
    let sourceReplayPending = 0;
    let boundVideo: HTMLVideoElement | null = null;
    let sentenceMode = false;
    let sentenceEnd = 0;
    let sentenceAction = false;
    const mediaEvents = ['play', 'seeking', 'emptied', 'loadstart', 'ended'];

    // refreshProvider 意为刷新公开翻译配置，无参数，初始化和设置变更后调用
    // 只接收模式模型和预译开关，版本号防止旧响应覆盖新设置，不读取密钥
    async function refreshProvider() {
      const revision = ++providerRevision;
      try {
        const info = await browser.runtime.sendMessage({ type: 'FLOWWORD_PROVIDER_PUBLIC' });
        if (!ctx.isInvalid && revision === providerRevision && info?.ok) provider = { mode: info.mode, model: info.model, prefetch: info.prefetch === true };
      } catch { if (revision === providerRevision) provider = {}; }
    }   // 内容脚本只接收公开模式和开关，接口地址与密钥始终留在扩展页面和后台

    // repeatSentence 意为重听当前原句，无参数，面板按钮和浏览器快捷键共用
    // 原生轨道按真实 cue 结束，DOM 回放中观察目标字幕切换，点击时刻不作为终点
    async function repeatSentence() {
      intensive.stop();
      const context = controller.getSnapshot().context;
      const snapshot = context ?? subtitlePort.capture(videos.capture(), settings.offset);
      const video = videos.current();
      if (!video || pageKey() !== snapshot.videoKey) throw new Error('视频已切换，请重新捕获');
      following = false;
      const key = snapshot.videoKey;
      const source = video.currentSrc;
      subtitles.sample();
      await replay.repeat(video, latestObservedRange(snapshot, subtitles.cache.all()), () => videos.current() === video && pageKey() === key && video.currentSrc === source,
        () => { try { controller.adoptReplayPause(); } catch { controller.reset(); } },
        snapshot.selected.source === 'youtube-dom' ? createDomReplayBoundary(snapshot, readVisibleYouTubeCaption, () => video.currentTime) : undefined,
        (message) => controller.releaseReplayControl(message));
      if (context && replay.active) controller.rebaseHandle();   // 句末暂停属于用户主动要求的重听，新归属允许显式继续
    }

    // seekSourceVideo 定位video的真实time，metadata和seeked必须完成，超时或被其他跳转替换时拒绝操作
    async function seekSourceVideo(video: HTMLVideoElement, time: number): Promise<void> {
      if (video.readyState < 1) await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => { video.removeEventListener('loadedmetadata', ready); reject(new Error('视频尚未加载，已打开来源，请稍后重试')); }, 8000);
        // ready 表示媒体信息可用，无参数，只用于当前定位等待
        const ready = () => { clearTimeout(timer); resolve(); };
        video.addEventListener('loadedmetadata', ready, { once: true });
      });
      if (!Number.isFinite(video.duration) || time >= video.duration) throw new Error('收藏时间超出当前视频范围');
      video.pause();
      if (Math.abs(video.currentTime - time) < 0.03) return;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => { video.removeEventListener('seeked', finished); reject(new Error('视频定位超时，请在来源页手动定位')); }, 8000);
        // finished 核对真实跳转结果，无参数，用户跳到其他时间时不继续控制旧目标
        const finished = () => { clearTimeout(timer); Math.abs(video.currentTime - time) < 0.25 ? resolve() : reject(new Error('定位已被其他跳转替换')); };
        video.addEventListener('seeked', finished, { once: true }); video.currentTime = time;
      });
    }

    // jumpSubtitle 定位当前已加载的字幕，不从没有权限的网站读取轨道
    async function jumpSubtitle(start: number) {
      const context = controller.getSnapshot().context;
      const video = videos.current();
      const selected = context?.segments.find(item => item.start === start && item.source === context.selected.source);
      if (!context || !video || !selected || pageKey() !== context.videoKey || sentenceAction) return;
      if (sentenceMode) { await playSentence(start); return; }
      sentenceAction = true;
      const media = video.currentSrc;
      try {
        await seekSourceVideo(video, Math.max(0, start - context.offset));
        if (videos.current() !== video || video.currentSrc !== media || pageKey() !== context.videoKey) return;
        await controller.capture(context.offset);
        controller.adoptReplayPause();
      } finally { sentenceAction = false; }
    }

    // playSentence 按原生字幕轨道播放一句，复用媒体身份校验与句末暂停
    async function playSentence(start?: number) {
      const context = controller.getSnapshot().context;
      const video = videos.current();
      if (!context || !video || context.selected.source === 'youtube-dom' || sentenceAction || pageKey() !== context.videoKey) return;
      const selected = start === undefined ? context.selected : context.segments.find(item => item.start === start && item.source === context.selected.source);
      if (!selected) return;
      const snapshot = { ...context, selected, targetTime: selected.start };
      const range = latestObservedRange(snapshot, []);
      const media = video.currentSrc;
      const stillCurrent = () => videos.current() === video && video.currentSrc === media && pageKey() === context.videoKey;
      sentenceAction = true;
      try {
        intensive.stop(); following = false;
        await controller.follow(snapshot, true);
        if (!sentenceMode || !stillCurrent()) return;
        sentenceEnd = range.end;
        const timing = { start: Math.max(0, range.start - context.offset), end: Math.max(0, range.end - context.offset) };
        await replay.repeat(video, timing, stillCurrent, () => controller.adoptReplayPause(), undefined, controller.releaseReplayControl.bind(controller));
      } finally { sentenceAction = false; }
    }

    async function toggleSentenceMode() {
      if (sentenceMode) { sentenceMode = false; replay.cancel(); render(); return; }
      sentenceMode = true;
      videos.current()?.focus({ preventScroll: true });
      try { await playSentence(); }
      catch (error) { sentenceMode = false; throw error; }
      finally { render(); }
    }

    ctx.addEventListener(window, 'keydown', (event) => {
      const key = event as KeyboardEvent;
      if (!sentenceMode || sentenceAction || replay.active || !key.isTrusted || key.key !== ' ' || key.repeat || key.altKey || key.metaKey || key.ctrlKey || key.shiftKey) return;
      if (key.composedPath().some(node => node instanceof Element && node.matches('input,textarea,select,button,a,[contenteditable]'))) return;
      const context = controller.getSnapshot().context;
      const next = context?.segments.find(item => item.source === context.selected.source && item.start >= sentenceEnd - 0.02 && item.start > context.selected.start + 0.05);
      if (!next) { sentenceMode = false; controller.notify('已到字幕列表末尾'); render(); return; }
      key.preventDefault(); key.stopPropagation();
      void playSentence(next.start).catch(error => controller.notify(error instanceof Error ? error.message : '无法播放下一句'));
    }, { capture: true });

    // replaySource 重听value收藏来源，只在页面身份和实时字幕匹配时控制播放，不信任收藏的结束时间
    async function replaySource(value: unknown): Promise<void> {
      const source = normalizeReplaySource(value);
      if (!settings.enabled || !sourceMatches(source, location.href, pageKey())) throw new Error('当前页面不是已授权的收藏视频来源');
      const video = videos.current(); if (!video) throw new Error('来源播放器尚未就绪，请稍后重试');
      sourceReplayPending++;
      prefetchAbort?.abort(); prefetchRevision++; prefetchPending = false;
      try {
        following = false; replay.cancel(); controller.reset();
        await seekSourceVideo(video, source.time);
        if (ctx.isInvalid || videos.current() !== video || !sourceMatches(source, location.href, pageKey())) throw new Error('来源页面或视频已切换');
        subtitles.sample();
        let snapshot = subtitlePort.capture(videos.capture(), 0);
        const expected = normalizeText(source.sentence);
        if (snapshot.selected.source !== 'youtube-dom') {
          const loaded = readTrackSegments(selectEnglishTrack(video), snapshot.selected.source === 'generic-track' ? 'generic-track' : 'text-track');
          for (const selected of loaded.filter((cue) => cue.start >= source.time - 0.2 && cue.start <= source.time + 12)) {
            const candidate = { ...snapshot, selected, segments: loaded, targetTime: selected.start };
            if (normalizeText(assembleSentence(candidate).text) === expected) { snapshot = candidate; break; }
          }
        }
        const actual = normalizeText(snapshot.selected.text);
        if (!actual || !(expected === actual || expected.includes(actual) || normalizeText(assembleSentence(snapshot).text) === expected)) throw new Error('已定位来源，但当前字幕与收藏原句不匹配，请手动确认');
        const key = snapshot.videoKey; const media = video.currentSrc;
        void controller.follow(snapshot, true);
        await replay.repeat(video, latestObservedRange(snapshot, subtitles.cache.all()), () => videos.current() === video && pageKey() === key && video.currentSrc === media,
          () => { try { controller.adoptReplayPause(); } catch { controller.reset(); } },
          snapshot.selected.source === 'youtube-dom' ? createDomReplayBoundary({ ...snapshot, selected: { ...snapshot.selected, text: expected } }, readVisibleYouTubeCaption, () => video.currentTime) : undefined,
          (message) => controller.releaseReplayControl(message));
      } finally { sourceReplayPending--; }
    }


    // startFollow 意为启用字幕播放跟随，无参数，由面板明确操作启动
    // 先检查主视频，再播放并进入跟随，不把后续云端译文速度当作视频暂停条件
    async function startFollow() {
      intensive.stop();
      videos.capture();   // 先验证普通视频、主对象与来源，失败时保持当前学习内容
      const video = videos.current()!;
      replay.cancel(); controller.reset();
      following = true; lastFollow = ''; followOwnPlay = video;
      try { await video.play(); }
      catch { following = false; throw new Error('浏览器未允许播放，请点击视频后再启用字幕跟随'); }
      finally { followOwnPlay = null; }
      followTick();
    }   // 用户主动启用跟随时播放，后续字幕更新不再暂停视频

    // followTick 意为处理当前跟随字幕，无参数，启用后周期调用
    // 只在真实字幕变化时分析，正常字幕间隙等待，关闭或切换页面后不重新弹出
    function followTick() {
      if (!following || !boundVideo || boundVideo.paused) return;
      try {
        const snapshot = subtitlePort.capture(videos.capture(), settings.offset);
        const key = JSON.stringify([snapshot.videoKey, snapshot.selected.start, snapshot.selected.text]);
        if (key === lastFollow) return;
        lastFollow = key;
        void controller.follow(snapshot);
      } catch { /* 正常字幕间隙等待下一条真实字幕，不生成原句 */ }
    }

    // prefetchTick 意为播放中有限预译，无参数，由采样周期调用
    // 需要联网云模式和独立预译授权，DOM 稳定后只译已出现当前句，真实轨道可加下一句
    function prefetchTick() {
      const video = boundVideo;
      if (!video || video.paused || replay.active || sourceReplayPending > 0 || !settings.onlineTranslation || provider.mode !== 'cloud' || !provider.prefetch || prefetchPending) return;
      try {
        const snapshot = subtitlePort.capture(videos.capture(), settings.offset);
        const current = assembleSentence(snapshot);
        const captionKey = JSON.stringify([snapshot.videoKey, current.text]);
        const now = Date.now();
        if (captionKey !== stableCaption) { stableCaption = captionKey; stableSince = now; }
        if (snapshot.selected.source === 'youtube-dom' && now - stableSince < 600 || now - lastPrefetch < 2000) return;
        const context = subtitleTimeline(snapshot, current).filter((item) => item.text !== current.text).slice(0, 2).map((item) => item.text);
        const items: PrefetchItem[] = [{ sentence: current.text, context }, ...prefetchItems(snapshot)];
        const fresh = items.filter((item) => item.sentence.length <= 2000 && (() => { const record = attemptedPrefetch.get(JSON.stringify([provider.model, snapshot.videoKey, item])); return !record || !record.complete && record.attempts < 3 && now >= record.nextAt; })()).slice(0, 2);
        if (!fresh.length) return;
        fresh.forEach((item) => { const key = JSON.stringify([provider.model, snapshot.videoKey, item]); const previous = attemptedPrefetch.get(key); attemptedPrefetch.set(key, { attempts: (previous?.attempts ?? 0) + 1, nextAt: now + 4000, complete: false }); });
        if (attemptedPrefetch.size > 100) attemptedPrefetch.delete(attemptedPrefetch.keys().next().value!);
        lastPrefetch = now; prefetchPending = true;
        const revision = prefetchRevision;
        prefetchAbort = new AbortController();
        void requestLearningMessage({ type: 'FLOWWORD_PREFETCH', items: fresh }, prefetchAbort.signal).then((response) => {
          if (revision !== prefetchRevision) return;
          fresh.forEach((item) => { const key = JSON.stringify([provider.model, snapshot.videoKey, item]); const record = attemptedPrefetch.get(key); if (!record) return; const result = response?.results?.find((value: { text: string; complete?: boolean }) => value.text === item.sentence); record.complete = result?.complete === true; record.nextAt = Date.now() + Math.min(16000, record.attempts * 4000); });
        }).catch(() => {}).finally(() => {
          if (revision === prefetchRevision) prefetchPending = false;
        });
      } catch { /* 不可读字幕不触发联网，不影响普通视频播放 */ }
    }   // 默认关闭，原生字幕预译当前和下一句，DOM 只发送已经稳定出现的内容

    // unsubscribe 保存阶段监听的清理函数，监听回调无参数并读取控制器当前状态
    // IDLE 停止跟随和重听，重新捕获先退出旧播放辅助会话，失效时解除订阅
    let lastBroadcastPhase = 'IDLE';
    const unsubscribe = controller.subscribe(() => {
      const snapshot = controller.getSnapshot();
      const phase = snapshot.phase;
      if (phase === 'IDLE') { following = false; lastFollow = ''; intensive.stop(); replay.cancel(); if (sentenceMode) { sentenceMode = false; render(); } }
      if (phase === 'CAPTURING' || phase === 'RESUME') { following = false; intensive.stop(); replay.cancel(); }
      const pausedState = phase !== 'IDLE' && phase !== 'RESUME' && (snapshot.canResume || phase === 'READY');
      const key = phase + ':' + pausedState;
      if (key !== lastBroadcastPhase) {
        lastBroadcastPhase = key;
        void browser.runtime.sendMessage({ type: 'FLOWWORD_DESKTOP_PHASE', phase, paused: pausedState, title: document.title, url: location.href }).catch(() => {});
      }
    });

    // render 意为刷新悬浮界面，无参数，挂载和外观配置变更时调用
    // 只把安全的学习状态及操作回调交给网页 UI，云端密钥不会传入组件
    let requestedPanel: { view: 'provider' | 'book' | 'scope'; revision: number } | undefined;
    function render() {
      root?.render(<FloatingApp controller={controller} settings={settings} requestedPanel={requestedPanel}
        onPosition={(position) => writeSetting('position', position)}
        onOffset={(offset) => writeSetting('offset', offset)}
        onAppearance={writeAppearance}
        onOnlineTranslation={(value) => writeSetting('onlineTranslation', value)}
        onRepeat={repeatSentence} onFollow={startFollow} onIntensive={intensiveAction} isIntensiveActive={() => intensive.active}
        onSubtitleJump={jumpSubtitle} onSentenceMode={toggleSentenceMode} sentenceMode={sentenceMode} />);
      renderSelection();
    }

    // renderSelection 刷新普通网页选区组件，无参数，不依赖视频存在，不传递模型密钥
    function renderSelection() { selectionRoot?.render(<SelectionApp enabled={settings.enabled} selectionEnabled={settings.selection?.enabled !== false} hoverEnabled={settings.selection?.hoverEnabled === true} hoverModifier={settings.selection?.hoverModifier} hoverPanel={settings.selection?.hoverPanel} autoTranslate={settings.selection?.autoTranslate === true} fixedAutoTranslate={settings.selection?.fixedAutoTranslate === true} pageUrl={selectionPageUrl} fontSize={settings.selection?.fontSize ?? DEFAULT_SELECTION.fontSize} theme={settings.selection?.theme ?? DEFAULT_SELECTION.theme} languageSettings={settings.language} requestedPanel={selectionPanel} />); }

    // intensiveAction 按用户action控制当前句精听，rate只用于本次循环，不调用额外模型
    // DOM每轮重新确认边界，无法确认时退出并归还控制权，不能用捕获时刻当作句末
    async function intensiveAction(action: 'start' | 'stop' | 'continue', rate: number) {
      if (action === 'stop') { intensive.stop(); controller.notify('精听已停止'); return; }
      if (action === 'continue') { await intensive.understood(); controller.close(); return; }
      const context = controller.getSnapshot().context;
      const video = videos.current();
      if (!context || !video || pageKey() !== context.videoKey) throw new Error('请先捕获当前字幕');
      following = false; subtitles.sample();
      const key = context.videoKey; const source = video.currentSrc;
      await intensive.start(video, latestObservedRange(context, subtitles.cache.all()),
        () => videos.current() === video && pageKey() === key && video.currentSrc === source, rate,
        context.selected.source === 'youtube-dom' ? () => createDomReplayBoundary(context, readVisibleYouTubeCaption, () => video.currentTime) : undefined,
        (message) => controller.releaseReplayControl(message));
      if (intensive.active) controller.rebaseHandle();
    }

    const uiCss = await (await fetch(browser.runtime.getURL('/') + 'content-scripts/flowword.css')).text();
    const ui = await createShadowRootUi(ctx, {
      name: 'flowword-ui',
      position: 'inline',
      anchor: 'body',
      css: uiCss,
      isolateEvents: ['keydown', 'keyup', 'keypress', 'click', 'dblclick', 'contextmenu', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'pointercancel'],
      // onMount 意为挂载 React，container 是隔离后的 Shadow 内容容器
      // 创建一个根节点后渲染，重复挂载由 UI 生命周期保证先移除旧实例
      onMount(container) {
        const app = document.createElement('div');
        container.append(app);
        root = createRoot(app);
        render();
      },
      // onRemove 意为移除 React，无参数，关闭插件或注入失效时调用
      // 释放组件与监听，后续重新启用再创建新根节点
      onRemove() {
        root?.unmount();
        root = undefined;
      },
    });

    const selectionUi = await createShadowRootUi(ctx, {
      name: 'flowword-selection-ui', position: 'inline', anchor: 'body',
      css: uiCss,
      isolateEvents: ['keydown', 'keyup', 'keypress', 'click', 'dblclick', 'contextmenu', 'mousedown', 'mouseup', 'pointerdown', 'pointerup'],
      // onMount 在独立ShadowRoot挂载选区组件，container只属于本扩展，普通页面不能读取设置iframe
      onMount(container) { const app = document.createElement('div'); container.append(app); selectionRoot = createRoot(app); renderSelection(); },
      // onRemove 卸载选区监听及其网络订阅，无参数，视频UI自身关闭不会触发本组件卸载
      onRemove() { selectionRoot?.unmount(); selectionRoot = undefined; },
    });

    // mediaChanged 意为处理播放来源或时间变化，event 为可选原生视频事件
    // 只放行明确内部重听和继续事件，外部 seek、换源及手动播放清理旧内容和归属
    function mediaChanged(event?: Event) {
      if (event && replay.ownsEvent(event)) return;
      if (event?.type === 'play' && followOwnPlay === event.target && following) return;
      if (event?.type === 'play' && controller.getSnapshot().phase === 'RESUME') return;
      if (sentenceMode) { sentenceMode = false; render(); }
      intensive.stop(); replay.cancel(); following = false; lastFollow = '';
      prefetchAbort?.abort(); prefetchAbort = undefined;
      prefetchRevision++; prefetchPending = false; stableCaption = ''; attemptedPrefetch.clear();
      controller.reset();
      subtitles.reset();
    }

    // bindVideo 意为切换正在监听的主视频，next 是新对象或 null
    // 先解除旧对象监听再绑定新对象，关闭插件传 null，绝不继续操作旧视频
    function bindVideo(next: HTMLVideoElement | null) {
      if (next === boundVideo) return;
      if (boundVideo) mediaEvents.forEach((event) => boundVideo!.removeEventListener(event, mediaChanged));
      mediaChanged();
      boundVideo = next;
      if (boundVideo) mediaEvents.forEach((event) => boundVideo!.addEventListener(event, mediaChanged));
    }

    // reparent 意为把悬浮层放到当前全屏容器，无参数，在全屏变化和挂载后调用
    // 容器全屏能容纳 UI，单独 video 全屏无法添加子层时隐藏悬浮层
    function reparent() {
      if (!mounted) return;
      const fullscreen = document.fullscreenElement;
      if (fullscreen?.tagName === 'VIDEO') {
        ui.shadowHost.hidden = true;   // 单独 video 元素全屏无法容纳悬浮 UI，明确列入支持限制
        return;
      }
      ui.shadowHost.hidden = false;
      const anchor = fullscreen ?? document.body;
      if (ui.shadowHost.parentElement !== anchor) anchor.append(ui.shadowHost);
    }

    // reconcile 意为协调开关页面和主视频，无参数，由周期及设置变化触发
    // 只在启用状态采样字幕，视频身份变化立即重置，失效会话不能重新挂载
    function reconcile() {
      if (ctx.isInvalid) return;
      if (selectionPageUrl !== location.href) { selectionPageUrl = location.href; renderSelection(); }
      const textEnabled = settings.enabled && (settings.selection?.enabled !== false || settings.selection?.hoverEnabled === true);
      if (textEnabled && !selectionMounted) { selectionUi.mount(); selectionMounted = true; }
      if (!textEnabled && selectionMounted) { selectionUi.remove(); selectionMounted = false; }
      const key = settings.enabled ? pageKey() : null;
      const enabled = settings.enabled && Boolean(key);
      if (key !== currentVideoKey) {
        mediaChanged();
        currentVideoKey = key;
      }
      if (enabled && !mounted) { ui.mount(); mounted = true; reparent(); }
      if (!enabled && mounted) { mediaChanged(); ui.remove(); mounted = false; }
      bindVideo(enabled ? videos.current() : null);
      if (enabled && boundVideo) { const readyKey = key + ':' + boundVideo.currentSrc; if (readyKey !== sourceReadyKey) { sourceReadyKey = readyKey; void browser.runtime.sendMessage({ type: 'FLOWWORD_SOURCE_READY' }).catch(() => {}); } }
      if (enabled) { subtitles.sample(); followTick(); prefetchTick(); }   // 关闭插件时不读取视频或字幕
    }

    // changed 意为接收存储变更，changes 是字段改动，area 指定存储区域
    // 仅处理本插件 local 设置，读取序号防止旧异步结果覆盖后来的开关操作
    const changed = async (changes: Record<string, Browser.storage.StorageChange>, area: string) => {
      if (area !== 'local' || !Object.values(STORAGE).some((key) => key in changes)) return;
      const revision = ++settingsRevision;
      try {
        const next = await readSettings();
        const scope = await readScope();
        if (ctx.isInvalid || revision !== settingsRevision) return;
        settings = { ...next, enabled: next.enabled && scopeAllows(scope, location.href) };
        reconcile();
        scheduler.wake();
        renderSelection();
        render();
        void refreshProvider();
      } catch (error) { console.warn('FloWord 设置读取失败', error); }
    };

    // messages 意为接收扩展内部消息，message 提供操作，sender 用于确认本扩展身份
    // 返回安全状态或命令结果，撤权按自身 origin 筛选，不接受网页跨来源调用
    const messages = (message: unknown, sender: Browser.runtime.MessageSender): Promise<unknown> | undefined => {
      if (sender.id !== browser.runtime.id || !message || typeof message !== 'object' || !('type' in message)) return;
      if ((message.type === 'FLOWWORD_SOURCE_PROBE' || message.type === 'FLOWWORD_SOURCE_REPLAY' || message.type === 'FLOWWORD_SOURCE_CONTINUE') && 'source' in message) {
        return (async () => {
          try {
            const source = normalizeReplaySource(message.source);
            const matches = settings.enabled && sourceMatches(source, location.href, pageKey());
            if (message.type === 'FLOWWORD_SOURCE_PROBE') return { ok: true, matches };
            if (!matches) return { ok: false, error: '当前页面不匹配收藏视频或插件未开启' };
            if (message.type === 'FLOWWORD_SOURCE_CONTINUE') {
              const video = videos.current(); if (!video) throw new Error('来源播放器尚未就绪');
              intensive.stop(); replay.cancel(); controller.reset();
              await seekSourceVideo(video, source.time);
              if (ctx.isInvalid || videos.current() !== video || !sourceMatches(source, location.href, pageKey())) throw new Error('来源视频已切换');
              await video.play(); return { ok: true, continued: true };
            }
            await replaySource(source); return { ok: true, replaying: true };
          } catch (error) { return { ok: false, error: error instanceof Error ? error.message : '来源重听失败' }; }
        })();
      }
      if (message.type === 'FLOWWORD_PING') {
        const currentVideo = boundVideo ?? videos.current();
        return Promise.resolve({
          type: 'FLOWWORD_STATUS', isVideoPage: Boolean(pageKey()), enabled: settings.enabled,
          phase: controller.getSnapshot().phase, paused: currentVideo ? currentVideo.paused : undefined,
          version: browser.runtime.getManifest().version, title: document.title, url: location.href,
        } satisfies PageStatus & { title: string; url: string; paused?: boolean });
      }
      if (message.type === 'FLOWWORD_PAGE_READER' && 'mode' in message) {
        const mode = message.mode;
        if (mode !== 'bilingual' && mode !== 'chinese' && mode !== 'paragraph' && mode !== 'off') return Promise.resolve({ ok: false });
        if (mode !== 'off' && (!settings.enabled || !settings.onlineTranslation)) return Promise.resolve({ ok: false, error: '请先开启 FloWord 和联网翻译' });
        return reader.start(mode).then(() => ({ ok: true }));
      }
      if (message.type === 'FLOWWORD_PANEL_OPEN' && 'view' in message && (message.view === 'provider' || message.view === 'book' || message.view === 'scope')) {
        if (!settings.enabled) return Promise.resolve({ ok: false, error: '请先在当前网页开启 FloWord' });
        if (!mounted || !pageKey()) { selectionPanel = { view: message.view, revision: (selectionPanel?.revision ?? 0) + 1 }; renderSelection(); return Promise.resolve({ ok: true }); }
        requestedPanel = { view: message.view, revision: (requestedPanel?.revision ?? 0) + 1 };
        render(); return Promise.resolve({ ok: true });
      }
      if (message.type === 'FLOWWORD_PROVIDER_CHANGED') { prefetchAbort?.abort(); attemptedPrefetch.clear(); void refreshProvider(); return Promise.resolve({ ok: true }); }
      if (message.type === 'FLOWWORD_SITE_REVOKED' && !youtube) {
        const revoked = 'origins' in message && Array.isArray(message.origins) && message.origins.includes(location.origin + '/*');
        if (revoked) ctx.abort();
        return Promise.resolve({ ok: true, revoked });
      }   // 后台撤权后只广播站点列表，无需继续读取已经失去权限的标签页网址
      if (message.type !== 'FLOWWORD_COMMAND' || !('command' in message)) return;
      return (async () => {
        if (!settings.enabled || !pageKey()) return { ok: false, reason: !settings.enabled ? 'disabled' : 'no-video', error: '请先开启悬浮球并打开受支持的视频页面' };
        const fromDesktop = 'desktop' in message && message.desktop === true;
        try {
          let resumed = false;
          if (message.command === 'repeat-sentence') await repeatSentence();
          else if (message.command === 'toggle-playback') {
            if (controller.getSnapshot().phase === 'IDLE' && !controller.getSnapshot().canResume) await controller.capture(settings.offset);
            else await controller.resume();
          } else if (message.command === 'play-pause') {
            const snap = controller.getSnapshot();
            if (snap.phase !== 'IDLE' || snap.canResume) {
              await controller.resume(true);
              const after = controller.getSnapshot();
              if (after.phase === 'ERROR') return { ok: false, reason: 'play-blocked', error: after.error || '浏览器未允许恢复播放，请点击视频的播放按钮' };
              resumed = true;
            } else {
              const currentVideo = boundVideo ?? videos.current();
              if (currentVideo?.paused) {
                try {
                  await currentVideo.play();
                  resumed = true;
                } catch {
                  return { ok: false, reason: 'play-blocked', error: '浏览器未允许恢复播放，请点击视频的播放按钮' };
                }
              } else {
                await controller.capture(settings.offset);
              }
            }
          } else return { ok: false, error: '未知快捷键操作' };
          const state = controller.getSnapshot();
          if (fromDesktop && (message.command === 'toggle-playback' || message.command === 'play-pause') && state.phase === 'ERROR' && !state.context) {
            const errorText = state.error || '当前视频没有可读英文字幕';
            const alreadyPaused = state.canResume;
            controller.close();
            return { ok: false, reason: 'no-subtitles', alreadyPaused, error: errorText };
          }
          const range = state.context ? sentenceRange(state.context) : undefined;
          return {
            ok: true,
            phase: state.phase,
            paused: state.phase !== 'IDLE' && state.phase !== 'RESUME',
            resumed,
            text: state.context?.text ?? '',
            start: range?.start,
            end: range?.end,
            title: document.title,
            url: location.href,
            videoKey: state.context?.videoKey,
          };
        } catch (error) { return { ok: false, error: error instanceof Error ? error.message : '操作失败' }; }
      })();
    };

    browser.storage.onChanged.addListener(changed);
    browser.runtime.onMessage.addListener(messages);
    ctx.addEventListener(document, 'fullscreenchange', reparent);
    ctx.addEventListener(document, 'yt-navigate-start', () => mediaChanged());
    ctx.addEventListener(document, 'yt-navigate-finish', () => { reconcile(); scheduler.wake(); });
    const scheduler = new ReconcileScheduler(reconcile, () => ({ enabled: settings.enabled,
      hidden: document.hidden, video: Boolean(boundVideo), playing: Boolean(boundVideo && !boundVideo.paused) }));
    ctx.addEventListener(document, 'visibilitychange', () => scheduler.wake());
    ctx.addEventListener(window, 'pageshow', () => scheduler.wake());
    ctx.addEventListener(window, 'popstate', () => scheduler.wake());
    ctx.addEventListener(window, 'hashchange', () => scheduler.wake());
    ctx.addEventListener(window, 'resize', () => scheduler.wake());
    ctx.addEventListener(document, 'play', () => scheduler.wake(), true);
    ctx.addEventListener(document, 'pause', () => scheduler.wake(), true);
    ctx.addEventListener(document, 'loadedmetadata', () => scheduler.wake(), true);
    // 视频元素增删及时唤醒，字幕文本和普通页面 DOM 变化不触发全页协调
    const videoObserver = new MutationObserver((records) => {
      if (!settings.enabled) return;
      if (records.some((record) => [...record.addedNodes, ...record.removedNodes].some((node) =>
        node instanceof Element && (node.matches('video') || Boolean(node.querySelector('video')))))) scheduler.wake();
    });
    videoObserver.observe(document.body, { childList: true, subtree: true });
    ctx.onInvalidated(() => {
      reader.close();
      scheduler.dispose(); videoObserver.disconnect();
      browser.storage.onChanged.removeListener(changed);
      browser.runtime.onMessage.removeListener(messages);
      bindVideo(null);
      controller.dispose();
      unsubscribe(); replay.cancel();
      subtitles.reset();
      ui.remove();
      selectionUi.remove();
    });
    const revision = ++settingsRevision;
    const latest = await readSettings();   // CSS 加载期间可能已经开关插件，注册监听后重新读取补齐初始化窗口
    const latestScope = await readScope();
    if (ctx.isInvalid) return;
    if (revision === settingsRevision) settings = { ...latest, enabled: latest.enabled && scopeAllows(latestScope, location.href) };
    reconcile();
    scheduler.wake();
    void refreshProvider();
  },
});
