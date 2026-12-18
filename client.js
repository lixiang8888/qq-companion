// DSH 右下角的桌面小窗（Client 半边）。
//
// 这个文件不经构建，浏览器直接加载：纯 JS，无 JSX/import/export，React 来自模块表。
// 行为：常驻 56px 气泡 → 点开 360×520 卡片；打开拉 history；发送走被 enqueue 的桌面回合，
// 返回的每条 parts 隔 300ms 落地；出错只给「重发」按钮，绝不自动重发。
window.__ModuleLoader__.load({
  id: 'qq-companion',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const DICT = {
      zh: {
        title: '小肥鱼',
        placeholder: '说点什么…',
        typing: '小肥鱼在打字…',
        empty: '还没有聊过',
        retry: '重发',
        noOwner: '还没认主，先在插件面板里配 ownerQQ',
        silent: '小肥鱼没说话',
        failed: '没发出去',
        send: '发送',
        close: '关闭',
        pick: '换头像',
        avatarFail: '换头像失败了',
      },
      en: {
        title: 'Xiaofeiyu',
        placeholder: 'Say something…',
        typing: 'Xiaofeiyu is typing…',
        empty: 'No messages yet',
        retry: 'Resend',
        noOwner: 'No owner configured yet',
        silent: 'Xiaofeiyu said nothing',
        failed: 'Not delivered',
        send: 'Send',
        close: 'Close',
        pick: 'Change avatar',
        avatarFail: 'Could not change avatar',
      },
    };

    const API = '/qq-companion/api/desk';
    const STAGGER = 300;
    // 头像不是必须的：数据目录里有 avatar.* 才显示，没有就还是「小肥鱼」三个字。
    const AVATAR = API + '/avatar';
    const avatarStyle = (size) => ({ width: size, height: size, borderRadius: '50%', objectFit: 'cover', display: 'block' });

    // 只用主题 token，深浅色跟随宿主；#fff 是需求指定的 user 气泡白字。
    const C = {
      overlayBg: 'var(--dsw-alias-bg-overlay)',
      layer2: 'var(--dsw-alias-bg-layer-2)',
      borderL1: 'var(--dsw-alias-border-l1)',
      borderL2: 'var(--dsw-alias-border-l2)',
      text: 'var(--dsw-alias-label-primary)',
      muted: 'var(--dsw-alias-label-secondary)',
      brand: 'var(--dsw-alias-brand-primary)',
      ok: 'var(--dsw-alias-state-success-primary)',
    };
    const WHITE = '#fff';

    const cardStyle = {
      position: 'fixed', right: 24, bottom: 92, zIndex: 60, pointerEvents: 'auto',
      width: 360, height: 520, display: 'flex', flexDirection: 'column',
      background: C.overlayBg, color: C.text,
      border: '1px solid ' + C.borderL1, borderRadius: 16, overflow: 'hidden',
      boxShadow: '0 12px 40px rgba(0,0,0,0.28)',
      fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif', fontSize: 13, lineHeight: 1.5,
    };
    const headerStyle = {
      flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 8,
      padding: '10px 12px', borderBottom: '1px solid ' + C.borderL1,
    };
    // 卡片头那颗头像本身就是按钮：点它选图换头像（没头像时是「小」字占位）。
    const avatarBtnStyle = {
      flex: '0 0 auto', width: 24, height: 24, padding: 0, border: 'none', borderRadius: '50%',
      background: C.layer2, color: C.muted, cursor: 'pointer', overflow: 'hidden',
      display: 'flex', alignItems: 'center', justifyContent: 'center', font: 'inherit', fontSize: 12,
    };
    const closeStyle = {
      background: 'transparent', border: 'none', color: C.muted, cursor: 'pointer',
      fontFamily: 'inherit', fontSize: 18, lineHeight: 1, padding: '0 4px',
    };
    const listStyle = {
      flex: '1 1 auto', minHeight: 0, overflowY: 'auto',
      display: 'flex', flexDirection: 'column', gap: 8, padding: 12,
    };
    const emptyStyle = { color: C.muted, textAlign: 'center', padding: '24px 0', fontSize: 12 };
    const barStyle = {
      alignSelf: 'center', maxWidth: '92%', display: 'flex', alignItems: 'center', gap: 6,
      background: C.layer2, color: C.muted, border: '1px solid ' + C.borderL1,
      borderRadius: 8, padding: '4px 8px', fontSize: 12,
    };
    const retryStyle = {
      background: 'transparent', border: 'none', color: C.brand, cursor: 'pointer',
      fontFamily: 'inherit', fontSize: 12, fontWeight: 600, padding: '0 2px',
    };
    const typingStyle = { alignSelf: 'flex-start', color: C.muted, fontSize: 12, padding: '2px 4px' };
    const composerStyle = {
      flex: '0 0 auto', display: 'flex', gap: 8, padding: 10,
      borderTop: '1px solid ' + C.borderL1,
    };
    const inputStyle = {
      flex: '1 1 auto', minWidth: 0, background: C.layer2, color: C.text,
      border: '1px solid ' + C.borderL2, borderRadius: 8, padding: '6px 8px',
      font: 'inherit', outline: 'none',
    };
    const sendStyle = {
      flex: '0 0 auto', background: C.brand, color: WHITE, border: 'none', borderRadius: 8,
      padding: '0 12px', font: 'inherit', fontWeight: 600,
    };
    const launcherStyle = {
      position: 'fixed', right: 24, bottom: 24, zIndex: 60, pointerEvents: 'auto',
      width: 56, height: 56, borderRadius: '50%', padding: 0,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: C.layer2, color: C.text, border: '1px solid ' + C.borderL2,
      boxShadow: '0 4px 16px rgba(0,0,0,0.18)',
      fontFamily: 'inherit', fontSize: 16, fontWeight: 600, cursor: 'pointer',
    };

    /** 系统灰条：silent / 失败 / 没认主。失败那一条带「重发」，手动点才重发。 */
    function SystemRow({ text, retry, pending, t, onRetry }) {
      return h('div', { style: barStyle },
        h('span', { style: { flex: '1 1 auto' } }, String(text || '')),
        retry
          ? h('button', {
            type: 'button', disabled: pending,
            onClick: () => { if (!pending) void onRetry(retry); },
            style: { ...retryStyle, opacity: pending ? 0.5 : 1, cursor: pending ? 'not-allowed' : 'pointer' },
          }, t('retry'))
          : null,
      );
    }

    /** 一条历史或新消息：user 靠右（品牌色白字），assistant 靠左（layer-2）。 */
    function MessageRow({ m, pending, t, onRetry }) {
      if (m.role === 'system') {
        return h(SystemRow, { text: m.system, retry: m.retry, pending, t, onRetry });
      }
      const mine = m.role === 'user';
      const texts = Array.isArray(m.texts) ? m.texts : [];
      return h('div', {
        style: {
          display: 'flex', flexDirection: 'column', gap: 2, maxWidth: '82%',
          alignSelf: mine ? 'flex-end' : 'flex-start',
          alignItems: mine ? 'flex-end' : 'flex-start',
        },
      },
        texts.map((text, i) => h('div', {
          key: i,
          style: {
            whiteSpace: 'pre-wrap', wordBreak: 'break-word',
            padding: '6px 10px',
            borderRadius: mine ? '12px 12px 4px 12px' : '12px 12px 12px 4px',
            background: mine ? C.brand : C.layer2,
            color: mine ? WHITE : C.text,
          },
        }, String(text))),
        m.at ? h('div', { style: { fontSize: 10, color: C.muted } }, new Date(m.at).toLocaleTimeString()) : null,
      );
    }

    function Desk({ t }) {
      const { useState, useEffect, useRef } = React;
      const [open, setOpen] = useState(false);
      const [messages, setMessages] = useState([]);
      const [draft, setDraft] = useState('');
      const [pending, setPending] = useState(false);
      const [notice, setNotice] = useState('');
      const [canChat, setCanChat] = useState(false);
      const [avatarSrc, setAvatarSrc] = useState('');
      const listRef = useRef(null);
      const fileRef = useRef(null);
      const timers = useRef([]);
      const alive = useRef(true);

      const stopTimers = () => {
        const ids = timers.current;
        timers.current = [];
        for (const id of ids) clearTimeout(id);
      };
      const later = (ms, fn) => {
        timers.current.push(setTimeout(() => { if (alive.current) fn(); }, ms));
      };
      const push = (m) => setMessages((prev) => prev.concat(m));

      // 组件卸载时清掉还在路上的 300ms 落地，之后的异步结果也不再写状态。
      useEffect(() => {
        alive.current = true;
        return () => { alive.current = false; stopTimers(); };
      }, []);

      // 探一下头像：有图（数据目录里的 avatar.*）就显示，没有就退回「小肥鱼」/「小」；404 不算错。
      useEffect(() => {
        const probe = new Image();
        probe.onload = () => setAvatarSrc(AVATAR);
        probe.onerror = () => setAvatarSrc('');
        probe.src = AVATAR;
        return () => { probe.onload = null; probe.onerror = null; };
      }, []);

      // 打开就重新拉 history：关掉再打开也走这里，以 host 的会话日志为准。
      useEffect(() => {
        if (!open) return undefined;
        let dead = false;
        stopTimers();
        setNotice('');
        (async () => {
          let out = null;
          try {
            const res = await fetch(API + '/history?limit=40');
            out = await res.json();
          } catch { out = null; }
          if (dead) return;
          if (!out) {
            setCanChat(false);
            setMessages([]);
            setNotice(t('failed'));
            return;
          }
          if (!out.ok || out.canChat === false) {
            setCanChat(false);
            setMessages([]);
            setNotice(t('noOwner'));
            return;
          }
          setCanChat(true);
          setMessages(Array.isArray(out.messages) ? out.messages : []);
        })();
        return () => { dead = true; };
      }, [open, t]);

      // 新消息、打字条、提示条出现时贴底。
      useEffect(() => {
        const el = listRef.current;
        if (el) el.scrollTop = el.scrollHeight;
      }, [messages, pending, notice]);

      // retry=true 是点「重发」：那句话的用户气泡已经在了，别再画一条。
      const send = async (raw, { retry = false } = {}) => {
        const text = String(raw == null ? '' : raw).trim();
        if (!text || pending) return;
        setPending(true);
        setDraft('');
        setNotice('');
        if (!retry) push({ role: 'user', texts: [text], at: Date.now() });
        let out = null;
        try {
          const res = await fetch(API + '/say', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text }),
          });
          out = await res.json();
        } catch { out = null; }
        if (!alive.current) return;
        setPending(false);
        if (!out) {
          push({ role: 'system', system: t('failed'), retry: text });
          return;
        }
        if (!out.ok) {
          // 服务端说这一轮没跑成（模型/网关出错）也给重发入口，不能让她的一句话就这么没了。
          push({ role: 'system', system: String(out.message || t('failed')), retry: text });
          return;
        }
        const parts = Array.isArray(out.parts) ? out.parts : [];
        let at = 0;
        for (const part of parts) {
          const delay = at;
          later(delay, () => push({ role: 'assistant', texts: [String(part)], at: Date.now() }));
          at += STAGGER;
        }
        if (out.sticker) {
          const sticker = String(out.sticker);
          later(at, () => push({ role: 'assistant', texts: ['（表情：' + sticker + '）'], at: Date.now() }));
          at += STAGGER;
        }
        if (out.silent) later(at, () => push({ role: 'system', system: t('silent') }));
      };

      // 换头像：选一张图原样 POST 过去，Host 裁成 256×256 存盘；回来换个带时间戳的 src，免得吃旧缓存。
      const upload = async (file) => {
        let out = null;
        try {
          const res = await fetch(AVATAR + '/set', {
            method: 'POST',
            headers: { 'content-type': file.type || 'application/octet-stream' },
            body: file,
          });
          out = await res.json();
        } catch { out = null; }
        if (!alive.current) return;
        if (!out || !out.ok) {
          push({ role: 'system', system: String((out && out.message) || t('avatarFail')) });
          return;
        }
        setAvatarSrc(AVATAR + '?t=' + (out.at || Date.now()));
      };
      const pick = (e) => {
        const file = e.target.files && e.target.files[0];
        e.target.value = '';
        if (file) void upload(file);
      };

      const disabled = pending || !canChat;
      const blocked = disabled || !draft.trim();

      return h('div', { style: { position: 'fixed', inset: 0, zIndex: 60, pointerEvents: 'none' } },
        open ? h('div', { style: cardStyle },
          h('div', { style: headerStyle },
            h('input', {
              type: 'file', accept: 'image/*', ref: fileRef, onChange: pick,
              style: { display: 'none' }, 'aria-hidden': 'true', tabIndex: -1,
            }),
            h('button', {
              type: 'button', title: t('pick'), 'aria-label': t('pick'),
              onClick: () => { if (fileRef.current) fileRef.current.click(); },
              style: avatarBtnStyle,
            }, avatarSrc
              ? h('img', { src: avatarSrc, alt: '', style: avatarStyle(24) })
              : h('span', null, t('title').slice(0, 1))),
            h('span', { style: { fontWeight: 600 } }, t('title')),
            h('span', { style: { width: 8, height: 8, borderRadius: '50%', background: C.ok, display: 'inline-block' } }),
            h('span', { style: { flex: '1 1 auto' } }),
            h('button', {
              type: 'button', title: t('close'), 'aria-label': t('close'),
              onClick: () => setOpen(false), style: closeStyle,
            }, '×'),
          ),
          h('div', { ref: listRef, style: listStyle },
            notice ? h(SystemRow, { text: notice, pending, t, onRetry: (text) => send(text, { retry: true }) }) : null,
            canChat && messages.length === 0 && !notice
              ? h('div', { style: emptyStyle }, t('empty'))
              : null,
            messages.map((m, i) => h(MessageRow, { key: i, m, pending, t, onRetry: (text) => send(text, { retry: true }) })),
            pending ? h('div', { style: typingStyle }, t('typing')) : null,
          ),
          h('div', { style: composerStyle },
            h('input', {
              value: draft, disabled, placeholder: t('placeholder'), 'aria-label': t('placeholder'),
              onChange: (e) => setDraft(e.target.value),
              onKeyDown: (e) => {
                // 中文输入法确认候选词的 Enter 不算发送。
                if (e.key !== 'Enter' || (e.nativeEvent && e.nativeEvent.isComposing) || e.keyCode === 229) return;
                e.preventDefault();
                void send(draft);
              },
              style: inputStyle,
            }),
            h('button', {
              type: 'button', disabled: blocked,
              onClick: () => void send(draft),
              style: { ...sendStyle, opacity: blocked ? 0.5 : 1, cursor: blocked ? 'not-allowed' : 'pointer' },
            }, t('send')),
          ),
        ) : null,
        h('button', {
          type: 'button', title: t('title'), 'aria-label': t('title'),
          onClick: () => setOpen((v) => !v), style: launcherStyle,
        }, avatarSrc ? h('img', { src: avatarSrc, alt: '', style: avatarStyle(54) }) : t('title')),
      );
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register('qq-desk', DICT), 'qq-companion: 桌面窗词条');
        const t = ctx.locale.bind('qq-desk');
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: 'qq-desk' }, () => h(Desk, { t })));
      },
    };
  },
});
