// 看屏兜底：动作 JSON 的抠取、给看图模型的提示、一局跑完后的材料。
import test from 'node:test';
import assert from 'node:assert/strict';
import { actionNote, parseVisionAction, runVisionSession, visionPrompt } from '../src/games/vision.js';

const GAME = {
  id: 'lightsout', title: '点灯', summary: '点一盏灯，它和上下左右一起翻转', controls: '点格子',
  start: 'document.getElementById("btn-start").click()',
  done: "!document.getElementById('over-overlay').classList.contains('hidden')",
  read: '{"moves":3}',
};

test('抠动作：正常 JSON、带代码围栏、多说两句都认；坏格式/坏坐标不认', () => {
  assert.deepEqual(parseVisionAction('{"look":"灯亮着","action":{"kind":"click","x":10,"y":20}}'),
    { look: '灯亮着', action: { kind: 'click', x: 10, y: 20 } });
  assert.deepEqual(parseVisionAction('```json\n{"look":"该按左","action":{"kind":"key","key":"左"}}\n```'),
    { look: '该按左', action: { kind: 'key', key: 'ArrowLeft' } });
  assert.deepEqual(parseVisionAction('行，我先等：{"look":"还在闪","action":{"kind":"wait","ms":99999}}'),
    { look: '还在闪', action: { kind: 'wait', ms: 10000 } });
  assert.deepEqual(parseVisionAction('{"action":{"kind":"quit"}}'), { look: '', action: { kind: 'quit' } });
  assert.equal(parseVisionAction('看不懂'), null);
  assert.equal(parseVisionAction('{"action":{"kind":"click","x":-1,"y":2}}'), null);
  assert.equal(parseVisionAction('{"action":{"kind":"key","key":"Hyper"}}'), null);
});

test('给看图模型的提示：带游戏名、规则、画面尺寸、一次一步', () => {
  const p = visionPrompt({ game: GAME, width: 1280, height: 800, recent: ['上一眼灯亮着'] });
  assert.match(p, /《点灯》/);
  assert.match(p, /点格子/);
  assert.match(p, /1280×800/);
  assert.match(p, /一次只做一步/);
  assert.match(p, /上一眼灯亮着/);
  // 2026-11-29：让它「先描述状态」会把思考预算烧穿（finish_reason=length、正文空），
  // 提示词必须压着它「别写分析、直接给动作」。这条测试防回退。
  assert.match(p, /不要写分析过程/);
  assert.doesNotMatch(p, /先看一眼，用一句中文说清/);
  assert.equal(actionNote({ action: { kind: 'click', x: 3, y: 4 } }), '点了 (3,4)');
  assert.equal(actionNote({ action: { kind: 'key', key: 'Space' } }), '按了 Space');
});

test('技能记忆：以前记下的打法只在这款游戏的提示里出现', () => {
  const p = visionPrompt({ game: GAME, width: 1280, height: 800, skills: ['先按行从上往下消', '别碰角'] });
  assert.match(p, /她以前记下的打法/);
  assert.match(p, /先按行从上往下消/);
  assert.doesNotMatch(visionPrompt({ game: GAME, width: 1280, height: 800 }), /她以前记下的打法/);
});

function fakeBrowser({ doneAfter = 1 } = {}) {
  const calls = { evals: [], clicks: [], keys: [] };
  let doneChecks = 0;
  let clicks = 0;
  return {
    calls,
    async evaluate(expr) {
      calls.evals.push(expr);
      if (/over-overlay/.test(expr)) { doneChecks += 1; return doneChecks > doneAfter; }
      if (expr === GAME.read) return '{"moves":3}';
      return 'ok';
    },
    async screenshot() { return { dataUrl: 'data:image/jpeg;base64,AAAA', width: 1280, height: 800 }; },
    async click(x, y) { clicks += 1; calls.clicks.push([x, y]); },
    async key(k) { clicks += 1; calls.keys.push(k); },
  };
}

test('看屏一局：截一张、点一下、赢了；材料只报次数和看到的话', async () => {
  const browser = fakeBrowser({ doneAfter: 1 });
  const out = await runVisionSession(GAME, {
    browser,
    see: async () => '{"look":"看到一盏亮着的灯","action":{"kind":"click","x":10,"y":20}}',
    progress: { wins: 1 },
    maxMinutes: 5, maxDecisions: 10, stepMs: 1,
    now: (() => { let t = 1000; return () => { t += 100; return t; }; })(),
  });
  assert.equal(out.victory, true);
  assert.equal(out.clicks, 1);
  assert.deepEqual(browser.calls.clicks, [[10, 20]]);
  assert.deepEqual(out.observations, ['看到一盏亮着的灯']);
  assert.match(out.facts, /点 1 下/);
  assert.match(out.facts, /游戏记了 3 步/);
  assert.match(out.facts, /这一局玩完了/);
  assert.equal(out.progress.wins, 2);
  assert.equal(out.progress.plays, 1);
});

test('看屏一局：看不懂这一步就等一手，不假装玩过', async () => {
  const browser = fakeBrowser({ doneAfter: 99 });
  const out = await runVisionSession(GAME, {
    browser,
    see: async () => '嗯？',
    maxMinutes: 5, maxDecisions: 1, stepMs: 1,
    now: (() => { let t = 1000; return () => { t += 100; return t; }; })(),
  });
  assert.equal(out.decisions, 1);
  assert.equal(out.clicks, 0);
  assert.equal(out.victory, false);
  assert.match(out.facts, /点 0 下/);
  assert.ok(out.actions.some((a) => /没看懂/.test(a.note)));
});

test('看屏一局：看懂但一直没动作，报「步数到上限」——不是「时间到了」', async () => {
  const browser = fakeBrowser({ doneAfter: 99 });
  const out = await runVisionSession(GAME, {
    browser,
    see: async () => '{"look":"看到棋盘","action":{"kind":"wait","ms":200}}',
    maxMinutes: 5, maxDecisions: 2, stepMs: 1,
    now: (() => { let t = 1000; return () => { t += 100; return t; }; })(),
  });
  assert.equal(out.reason, 'cap');
  assert.equal(out.waits, 2);
  assert.match(out.facts, /步数到上限了/);
});

test('看屏一局：第一次只写描述没给 JSON → 追问一次，第二次给了就照做', async () => {
  const browser = fakeBrowser({ doneAfter: 1 });
  const prompts = [];
  let asked = 0;
  const out = await runVisionSession(GAME, {
    browser,
    see: async ({ prompt }) => {
      asked += 1;
      prompts.push(prompt);
      return asked === 1 ? '画面里有一盏亮着的灯，下面还有几排格子。' : '{"look":"看到一盏亮着的灯","action":{"kind":"click","x":10,"y":20}}';
    },
    maxMinutes: 5, maxDecisions: 10, stepMs: 1,
    now: (() => { let t = 1000; return () => { t += 100; return t; }; })(),
  });
  assert.equal(out.clicks, 1, '追问之后应该点下去');
  assert.equal(out.rawFails.length, 1, '第一次的模型原话要留下来');
  assert.match(prompts[1], /只回那一行 JSON/);
});

test('看屏一局：一直只写描述 → 记下原话，不假装点过', async () => {
  const browser = fakeBrowser({ doneAfter: 99 });
  const out = await runVisionSession(GAME, {
    browser,
    see: async () => '画面里有一盏亮着的灯。',
    maxMinutes: 5, maxDecisions: 1, stepMs: 1,
    now: (() => { let t = 1000; return () => { t += 100; return t; }; })(),
  });
  assert.equal(out.clicks, 0);
  assert.equal(out.rawFails.length, 1, '原话只留一条就够定位；同一条不用重复记');
  assert.match(out.rawFails[0], /画面里有一盏亮着的灯/);
});

test('看屏一局：看图接口挂了就收摊，不记成玩过', async () => {
  const browser = fakeBrowser({ doneAfter: 99 });
  let asked = 0;
  const out = await runVisionSession(GAME, {
    browser,
    see: async () => { asked += 1; throw new Error('HTTP 500'); },
    maxMinutes: 5, maxDecisions: 5, stepMs: 1,
    now: (() => { let t = 1000; return () => { t += 100; return t; }; })(),
  });
  // 每步两次重试；连错 4 次才收摊（第 2 步结束）。偶发一次不该掐掉整局。
  assert.equal(asked, 4, '两步各试两次后收摊');
  assert.equal(out.reason, 'error');
  assert.equal(out.seeErrors, 4);
  assert.equal(out.decisions, 2, '失败的一步也算走过');
  assert.match(out.lastSeeError, /HTTP 500/);
  assert.ok(out.errorNotes.includes('HTTP 500'));
  assert.match(out.facts, /看屏出错/);
});

test('看屏一局：偶发一次看屏失败，下一步还能接着玩，不掐整局', async () => {
  const browser = fakeBrowser({ doneAfter: 3 });
  let asked = 0;
  const out = await runVisionSession(GAME, {
    browser,
    see: async () => {
      asked += 1;
      if (asked === 1) throw new Error('HTTP 429');
      return '{"look":"看到一盏亮着的灯","action":{"kind":"click","x":10,"y":20}}';
    },
    maxMinutes: 5, maxDecisions: 10, stepMs: 1,
    now: (() => { let t = 1000; return () => { t += 100; return t; }; })(),
  });
  assert.equal(out.seeErrors, 1);
  assert.equal(out.reason, 'done', '没被一次失败掐掉');
  assert.ok(out.clicks >= 1, '后面还在点');
  assert.ok(out.decisions >= 2);
});
