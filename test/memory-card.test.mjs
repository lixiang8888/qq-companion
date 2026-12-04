// 记忆卡：重要度、每天一档的模糊、补跑、永不遗忘的锚点、注入上限。
import test from 'node:test';
import assert from 'node:assert/strict';
import { DAY_MS, classify, createCard, forget, maintain, remember, render, restore, scoreMemory, stats, targetClarity, undoSupersede } from '../src/memory/card.js';

const T0 = Date.UTC(2026, 0, 1);
const rank = { trace: 0, fuzzy: 1, clear: 2, vivid: 3 };
const withImportance = (card, value) => { card.records[0].importance = value; return card; };

test('重要度：主人私聊 > 群里 > 普通；第一次额外加分', () => {
  const plain = scoreMemory('今天下雨了').score;
  const group = scoreMemory('今天下雨了', { owner: true, inGroup: true }).score;
  const priv = scoreMemory('今天下雨了', { owner: true }).score;
  assert.ok(priv > group && group > plain);
  assert.ok(scoreMemory('第一次见到你').score > scoreMemory('见到你').score);
  assert.ok(scoreMemory('嗯').score < 10, '太短的要扣分');
});

test('记住：同一条不重复存，再提到就回到清晰', () => {
  let card = withImportance(remember(createCard(T0), '他喜欢猫', { now: T0 }), 60);
  card = maintain(card, T0 + 20 * DAY_MS);
  assert.ok(rank[card.records[0].clarity] < 3, '放久了会模糊');
  card = remember(card, '他喜欢猫', { now: T0 + 20 * DAY_MS });
  assert.equal(card.records.length, 1);
  assert.equal(card.records[0].clarity, 'vivid');
  assert.equal(card.records[0].recallCount, 1);
});

test('锚点：主人的第一句话被置顶，永远清晰', () => {
  let card = createCard(T0);
  card = remember(card, '第一次和你说话', { now: T0, owner: true });
  const rec = card.records[0];
  assert.equal(rec.first, true);
  assert.equal(rec.pinned, true);
  assert.equal(rec.importance, 100);
  card = maintain(card, T0 + 200 * DAY_MS);
  assert.equal(card.records[0].clarity, 'vivid');
});

test('模糊：一天最多降一档，停机后按天补跑', () => {
  const card = withImportance(remember(createCard(T0), '随手提过的一件小事', { now: T0 }), 30);
  let prev = 3;
  for (let d = 1; d <= 6; d++) {
    const next = maintain(card, T0 + d * DAY_MS);
    const now = rank[next.records[0]?.clarity ?? 'trace'];
    assert.ok(prev - now <= 1, `第 ${d} 天降了 ${prev - now} 档`);
    prev = now;
  }
  assert.ok(prev < 3, '六天之后应该模糊了');
});

test('主人重要记忆：不会跌到只剩印象', () => {
  let card = createCard(T0);
  card = remember(card, '第一次见', { now: T0, owner: true });
  card = remember(card, '他跟我说了家里的事', { now: T0 + 1, owner: true });
  card.records[1].importance = 70;
  const late = maintain(card, T0 + 400 * DAY_MS);
  assert.ok(['vivid', 'clear'].includes(late.records[1].clarity), `实际 ${late.records[1].clarity}`);
  assert.equal(targetClarity(card.records[1], T0 + 400 * DAY_MS), 'clear');
});

test('情绪重量：那一刻很重的半年后还记得，不重的照旧会忘', () => {
  let card = remember(createCard(T0), '她说她叫菲比', { now: T0, owner: true, heat: 0.9 });
  card = remember(card, '嗯', { now: T0, heat: 0.05 });
  const [hot, cold] = card.records;

  const later = maintain(card, T0 + 180 * DAY_MS);
  const h = later.records.find((r) => r.id === hot.id);
  const c = later.records.find((r) => r.id === cold.id);
  assert.ok(['vivid', 'clear'].includes(h.clarity), `热的应该还清楚，实际 ${h.clarity}`);
  assert.equal(h.forgottenAt, undefined, '热过的事不能被清掉');
  assert.ok(c.forgottenAt !== undefined, '不重的日常闲话该忘就忘');
});

test('负向高热：记得「发生了什么」，但不给最清楚（你选的 A）', () => {
  // 先垫一条：空卡片的第一条会被当成「初次相遇」置顶，那是另一条规则。
  const seed = () => remember(createCard(T0), '随便说一句', { now: T0 });
  const bad = remember(seed(), '你凶我了', { now: T0, owner: true, heat: 0.9, mood: { v: 0.2, a: 0.7 } }).records.at(-1);
  assert.equal(targetClarity(bad, T0 + 30 * DAY_MS), 'clear', '难受的事细节降档，不是删掉');

  const good = remember(seed(), '你说喜欢我', { now: T0, owner: true, heat: 0.9, mood: { v: 0.85, a: 0.5 } }).records.at(-1);
  assert.equal(targetClarity(good, T0 + 30 * DAY_MS), 'vivid', '好的记忆该全留');
});

test('上下文：闲话记得他刚问的那句，身份类不加', () => {
  const card = remember(createCard(T0), '她叫菲比', { now: T0, owner: true, askedBy: '金发那个叫什么' });
  assert.match(render(card, { now: T0 }), /你刚说「金发那个叫什么」，答：她叫菲比/);

  const own = remember(createCard(T0), '我养了只猫', { now: T0, owner: true, askedBy: '刚才说什么呢' });
  assert.equal(own.records[0].askedBy, undefined, '身份类自己站得住，加了是重复一遍');
});

test('遗忘：不重要又很久的，被标记遗忘而不是立刻消失（可找回）', () => {
  let card = remember(createCard(T0), '嗯', { now: T0 });
  card = maintain(card, T0 + 60 * DAY_MS);
  assert.equal(card.records.length, 1, '软删除：记录还在，等着被找回');
  assert.equal(card.stats.forgotten, 1);
  assert.equal(card.records[0].forgottenAt, T0 + 60 * DAY_MS);
  assert.equal(stats(card).total, 0, '但不再算「她还记得的」');
  // 90 天保留期一过才真删
  card = maintain(card, T0 + 60 * DAY_MS + 91 * DAY_MS);
  assert.equal(card.records.length, 0);
  assert.equal(card.stats.purged, 1);
});

test('注入：初次相遇排最前，总量卡死', () => {
  let card = createCard(T0);
  card = remember(card, '第一次见面，在群里', { now: T0, owner: true });
  for (let i = 0; i < 30; i++) card = remember(card, `第 ${i} 件小事，有点长的一句描述，用来占位`, { now: T0 + i });
  const text = render(card, { now: T0 + 30, maxChars: 300 });
  assert.ok(text.length < 420, `实际 ${text.length}`);
  assert.match(text, /第一次见面/);
  assert.match(text, /不是他刚说的/);
});

test('注入：没有记忆时不注入空块', () => {
  assert.equal(render(createCard(T0), { now: T0 }), '');
});

test('安全阀：条数超上限时淘汰最不重要、最旧的，锚点不动', () => {
  let card = createCard(T0);
  card = remember(card, '第一次见面', { now: T0, owner: true }); // 锚点
  card.records[0].importance = 100;
  for (let i = 0; i < 5; i++) {
    card = remember(card, `第 ${i} 件普通小事，稍微长一点`, { now: T0 + i, maxRecords: 3 });
  }
  assert.equal(card.records.length, 3);
  assert.ok(card.records.some((r) => r.first), '锚点不能被淘汰');
  assert.ok(card.stats.evicted >= 3, `实际淘汰 ${card.stats.evicted}`);
});

test('注入：身份类记忆永远排在最前，哪怕是半年以前说的', () => {
  let card = createCard(T0);
  card = remember(card, '第一次见面', { now: T0, owner: true }); // 锚点占第一行
  card = remember(card, '我对花生过敏', { now: T0, owner: true });
  for (let i = 0; i < 5; i++) {
    card = remember(card, `今天第 ${i} 件闲事，写长一点才好入库`, { now: T0 + (i + 1) * 20 * DAY_MS, owner: true });
  }
  const lines = render(card, { now: T0 + 200 * DAY_MS, maxChars: 2200, query: '今天' }).split('\n');
  assert.match(lines[2], /花生/, `前三行是 ${JSON.stringify(lines.slice(0, 4))}`);
});

// 2026-12-04：一轮记忆块有九十条，模型不会自己在里面找"哪条跟这句有关"，只会抓最近那条
// （真机：把他两天前的原话当现在说）。分栏就是把"有关"和"其他"分开摆。
test('注入分栏：和这句有关的单独一栏，其他另起一栏；不问就不分', () => {
  let card = createCard(T0);
  card = remember(card, '他养了一只猫叫团子', { now: T0, owner: true });   // 锚点
  for (let i = 0; i < 6; i++) card = remember(card, `他说今天第 ${i} 件闲事，写得长一点`, { now: T0 + 1000 * (i + 1), owner: true });
  card = remember(card, '他其实怕黑', { now: T0 + 9000, owner: true });

  const text = render(card, { now: T0 + 20_000, maxChars: 2200, query: '怕黑' });
  assert.match(text, /【和这句有关的】\n- \[[^\]]+\] 他说过：「他其实怕黑」/);
  assert.match(text, /【其他还记得的】/);
  assert.ok(text.indexOf('他其实怕黑') < text.indexOf('第 0 件闲事'), '相关的排在其他前面');

  const plain = render(card, { now: T0 + 20_000, maxChars: 2200 });
  assert.doesNotMatch(plain, /【和这句有关的】/);
  assert.doesNotMatch(plain, /【其他还记得的】/, '没问就不分栏，老样子');
});

test('遗忘可逆：忘了不注入，但还在库里，找回就回来', () => {
  let card = remember(createCard(T0), '他讨厌香菜', { now: T0, owner: true });
  const id = card.records[0].id;
  card = forget(card, id, T0);
  assert.equal(render(card, { now: T0 }), '', '忘了就不该再注入');
  assert.equal(card.records.length, 1, '但记录还在（可找回）');
  assert.equal(stats(card).archived, 1);
  card = restore(card, id);
  assert.match(render(card, { now: T0 }), /香菜/, '找回之后又能想起来');
  assert.equal(stats(card).archived, 0);
});

test('回忆带当时的感受：难受和高兴各一句，中间地带不加', () => {
  let card = createCard(T0);
  card = remember(card, '我妈住院了', { now: T0, owner: true, mood: { v: 0.2, a: 0.6 } });
  card = remember(card, '他夸我可爱', { now: T0 + 1, owner: true, mood: { v: 0.9, a: 0.5 } });
  card = remember(card, '今天吃了面', { now: T0 + 2, owner: true, mood: { v: 0.5, a: 0.3 } });
  const text = render(card, { now: T0, maxChars: 2000 });
  const line = (t) => text.split('\n').find((l) => l.includes(t)) || '';
  assert.match(line('我妈住院了'), /那会儿我挺难受/);
  assert.match(line('他夸我可爱'), /那会儿我挺高兴/);
  assert.doesNotMatch(line('今天吃了面'), /那会儿/, '心情一般就不占字数');
});

test('统计：分档计数', () => {
  let card = createCard(T0);
  card = remember(card, '一二三四五六', { now: T0 });
  card = remember(card, '七八九十十一', { now: T0 });
  card = maintain(card, T0 + DAY_MS);
  const s = stats(card);
  assert.equal(s.total, 2);
  assert.equal(s.forgotten, 0);
});

// 分类存在的理由：400 天、3000 条封顶之后，「我对花生过敏」会被日常闲聊挤出去。
test('分类：关于他是谁 / 发生过什么 / 日常闲话', () => {
  assert.equal(classify('我养了一只猫叫团子'), 'identity');
  assert.equal(classify('我对花生过敏'), 'identity');
  assert.equal(classify('我下个月要考试'), 'event');
  assert.equal(classify('今天好累'), 'chatter');
});

test('身份类记忆不会被闲聊挤掉', () => {
  let card = createCard(T0);
  card = remember(card, '我对花生过敏', { now: T0, owner: true });
  for (let i = 0; i < 20; i++) {
    card = remember(card, `今天第 ${i} 件闲事，写长一点好入库`, { now: T0 + i * 1000, owner: true, maxRecords: 3 });
  }
  assert.ok(card.records.some((r) => r.text === '我对花生过敏'), '身份类不能先被淘汰');
  assert.equal(card.records.length, 3);
});

test('身份类记忆放很久也不会只剩印象', () => {
  let card = createCard(T0);
  card = remember(card, '我妈住在杭州', { now: T0, owner: true });
  card = maintain(card, T0 + 120 * DAY_MS);
  const rec = card.records.find((r) => r.text === '我妈住在杭州');
  assert.ok(rank[rec.clarity] >= rank.clear, `实际 ${rec.clarity}`);
});

test('记忆有来源：他的原话逐字留一份', async () => {
  const { createCard, remember, isGrounded } = await import('../src/memory/card.js');
  const card = remember(createCard(0), '他养了只猫叫团子', { now: 1, owner: true });
  const rec = card.records[0];
  assert.equal(rec.source, 'said');
  assert.equal(rec.quote, '他养了只猫叫团子');
  assert.equal(isGrounded(rec), true);
});

test('她自己推出来的，不许冒充「关于他是谁」', async () => {
  const { createCard, remember, isGrounded } = await import('../src/memory/card.js');
  const card = remember(createCard(0), '他的名字是张三', { now: 1, source: 'inferred' });
  const rec = card.records[0];
  assert.equal(rec.kind, 'chatter', '推断只能落在闲话这一档');
  assert.equal(rec.quote, '', '没有原话就没有原话');
  assert.equal(isGrounded(rec), false);
});

test('系统里真发生过的事算有根', async () => {
  const { createCard, remember, isGrounded } = await import('../src/memory/card.js');
  const card = remember(createCard(0), '今天他走了很久', { now: 1, source: 'seen' });
  assert.equal(isGrounded(card.records[0]), true);
});

// 真机上她说过「昨天」讲的是两天前的事。记忆标签原来按 24 小时算，
// 00:10 看前天晚上 23:30 的事只有 1 天多，就被标成了「昨天」。
test('记忆标签按日历日算：00:10 看前天晚上，是「前天」不是「昨天」', () => {
  const at = new Date(2026, 5, 1, 23, 30).getTime(); // 6-01 23:30
  const card = remember(createCard(0), '他说他小时候在河边长大，家里还养过一条狗', { now: at, owner: true });
  assert.match(render(card, { now: at + 20 * 60e3 }), /\[今天 23:30\]/);
  assert.match(render(card, { now: new Date(2026, 5, 3, 0, 10).getTime() }), /\[前天 23:30\]/);
});

test('记忆标签：过了午夜也还是「昨天」，不会变成「2 天前」', () => {
  const card = remember(createCard(0), '他说他小时候在河边长大，家里还养过一条狗', {
    now: new Date(2026, 4, 31, 8, 0).getTime(), // 5-31 早
    owner: true,
  });
  assert.match(render(card, { now: new Date(2026, 5, 1, 23, 50).getTime() }), /\[昨天 08:00\]/);
});

// 2026-11-28：她说「前天夜里两点你在干嘛」——数据里根本没有 02:00 这件事。
// 根子是记忆只给日期、不给钟点，模型自己补了一个「两点」。现在：
//   · 他的话带时刻（那是可以核对的）；
//   · 她自己的活动/想法不带时刻（那晚在动的是谁，要一眼分得清）。
test('记忆：他的话带钟点，她自己的记录不带', () => {
  const at = new Date(2026, 5, 1, 23, 30).getTime();
  const mine = remember(createCard(0), '他说他小时候在河边长大', { now: at, owner: true });
  assert.match(render(mine, { now: at + 60e3 }), /\[今天 23:30\]/);

  const hers = remember(createCard(0), '看《放开那个女巫》第一章，看到「你好」', { now: at, source: 'seen' });
  const line = render(hers, { now: at + 60e3 });
  assert.match(line, /\[今天\]/);
  assert.ok(!/\[今天 \d{2}:\d{2}\]/.test(line), '她自己的活动不报钟点');
});

// 2026-12-04 真机：她把我 12-03 说的「没看到你前面发给我的戳一戳」当成自己现在要说的话
// 发了出去。根子是他的原话在记忆块里没有归属，只是一行裸句子。
test('记忆标明归属：他的话写「他说过」，不是她此刻要说的话', () => {
  const at = new Date(2026, 5, 1, 23, 30).getTime();
  const his = remember(createCard(0), '没看到你前面发给我的戳一戳', { now: at, owner: true });
  const text = render(his, { now: at + 60e3 });
  assert.match(text, /他说过：「没看到你前面发给我的戳一戳」/);
  assert.match(text, /别照抄成自己此刻要说的话/, '规矩要写在她眼前');

  // 短回复带「你刚说…答：」已经交代过来龙去脉，不重复加
  const qa = remember(createCard(0), '她叫菲比', { now: at, owner: true, askedBy: '金发那个叫什么' });
  const qaLine = render(qa, { now: at + 60e3 }).split('\n')[1];   // 只看记忆那一行，尾注里本来就有「他说过」
  assert.match(qaLine, /你刚说「金发那个叫什么」，答：她叫菲比/);
  assert.doesNotMatch(qaLine, /他说过/);

  // 她自己看到/想到的不加：那是她的记忆，不是他说的
  const seen = remember(createCard(0), '看《放开那个女巫》第一章，看到「你好」', { now: at, source: 'seen' });
  assert.doesNotMatch(render(seen, { now: at + 60e3 }).split('\n')[1], /他说过/);
});

test('记忆注入的说明写清：带钟点的是他说话的时刻', () => {
  const card = remember(createCard(0), '他说他小时候在河边长大', { now: 1000, owner: true });
  const text = render(card, { now: 1000 + 60e3 });
  assert.match(text, /带钟点的都是他说话的时刻/);
  assert.match(text, /别编时间/);
});
