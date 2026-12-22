// 消息映射与拆条：协议细节在这里钉死，真机出问题时先怀疑传输层。
import test from 'node:test';
import assert from 'node:assert/strict';
import { forwardIdOf, forwardIds, forwardPicCount, forwardReplyIds, forwardPicSegments, normalizeMessage, renderForward, splitReply, withoutStageDirections } from '../src/message.js';

const base = { post_type: 'message', self_id: 100, time: 1700000000 };

test('私聊：文本 + 图片 → 统一形状', () => {
  const m = normalizeMessage({
    ...base,
    message_type: 'private',
    user_id: 42,
    message_id: 7,
    sender: { nickname: '小明' },
    message: [{ type: 'text', data: { text: '在吗 ' } }, { type: 'image', data: { file: 'a.jpg' } }],
  });
  assert.equal(m.chatId, 'private:42');
  assert.equal(m.kind, 'private');
  assert.equal(m.text, '在吗 [图片]');
  assert.equal(m.messageId, '7');
  assert.equal(m.at, 1700000000000);
});

test('群聊：带群号；缺群号则丢弃', () => {
  const ok = normalizeMessage({ ...base, message_type: 'group', group_id: 9, user_id: 1, message: [{ type: 'text', data: { text: 'hi' } }] });
  assert.equal(ok.chatId, 'group:9');
  assert.equal(normalizeMessage({ ...base, message_type: 'group', user_id: 1 }), null);
});

test('@ 段与未知段不让文本崩', () => {
  const m = normalizeMessage({
    ...base, message_type: 'group', group_id: 9, user_id: 1,
    message: [{ type: 'at', data: { name: '大肥鱼' } }, { type: 'text', data: { text: '你看' } }, { type: 'mystery' }],
  });
  assert.match(m.text, /@大肥鱼/);
  assert.match(m.text, /\[mystery\]/);
});

test('非消息事件返回 null', () => {
  assert.equal(normalizeMessage({ post_type: 'notice' }), null);
  assert.equal(normalizeMessage(null), null);
});

test('拆条：长段落按句末标点拆，不甩小作文', () => {
  const long = '今天真的发生了很多事。早上差点迟到，地铁还坏了一站。中午吃饭排了二十分钟队。下午开会开到五点。晚上回来路上买了两个包子。';
  const parts = splitReply(long, { max: 6, maxChars: 30 });
  assert.ok(parts.length > 1, '应该拆成多条');
  assert.ok(parts.every((p) => p.length <= 40), `有超长条：${parts.map((p) => p.length)}`);
  assert.ok(parts.every((p) => /[。！？]?$/.test(p)));
});

test('拆条：没有标点的超长句也会被切成可发的长度', () => {
  const parts = splitReply('啊'.repeat(700), { max: 4, maxChars: 200 });
  assert.ok(parts.length >= 3);
  assert.ok(parts.every((p) => p.length <= 200));
});

test('拆条：按换行、去空行；超过 4 条并进最后一条，不丢内容', () => {
  assert.deepEqual(splitReply('一\n\n二\n三'), ['一', '二', '三']);
  // 以前这里是 ['1','2','3','4']，第 5、6 句被静默吞掉——她写下来的话不能丢。
  assert.deepEqual(splitReply('1\n2\n3\n4\n5\n6'), ['1', '2', '3', '4 5 6']);
  assert.deepEqual(splitReply('  '), []);
  assert.deepEqual(splitReply('一句话\n'), ['一句话']);
});

// 真机上她把上下文里的时间标注抄进了回话：「（今天 04:52）你哥这仗打得…」。
// 标注是给模型看的，不是话的一部分——发出去之前剥掉；她自然说的时间不动。
test('她抄进来的时间标注被剥掉，自然说的时间不动', () => {
  assert.deepEqual(splitReply('（今天 04:52）你哥这仗打得，我一边鼓掌一边发凉'), ['你哥这仗打得，我一边鼓掌一边发凉']);
  assert.deepEqual(splitReply('[昨天 23:30] 睡了'), ['睡了']);
  assert.deepEqual(splitReply('行，那你说说（今天 22:05）那明天到了记得喊我'), ['行，那你说说那明天到了记得喊我']);
  assert.deepEqual(splitReply('我七点就起了'), ['我七点就起了'], '她自己的说法不动');
  assert.deepEqual(splitReply('（今天）好吧'), ['（今天）好吧'], '没有钟点的括号不碰');
});

// 他括号里写的是聊天框里的剧本（「（偷看裙底）」），不是真的伸手过来。
// 以前这句话原样进情绪评估，「没穿」这种词还能真把她撩到——现在先剥掉再算。
test('括号里的动作和画面被剥掉，括号外的话留下', () => {
  assert.equal(withoutStageDirections('（偷看宝宝裙底）').trim(), '');
  assert.equal(withoutStageDirections('(看见没穿)').trim(), '');
  assert.equal(withoutStageDirections('（你看了一眼他发来的图：一只猫。）'), ' ');
  assert.equal(withoutStageDirections('喜欢你（抱住）'), '喜欢你 ');
  assert.equal(withoutStageDirections('【图片】真好').trim(), '真好');
  assert.equal(withoutStageDirections('没有括号就原样'), '没有括号就原样');
});

test('颜文字不能被拦腰切断：括号里的标点不算句末', () => {
  const long = '好累啊'.repeat(80) + '(´；ω；｀)' + '真的'.repeat(80);
  const parts = splitReply(long, { max: 4, maxChars: 300 });
  assert.ok(parts.some((p) => p.includes('(´；ω；｀)')), JSON.stringify(parts));
});

test('括号里的句号不切，括号外的切', () => {
  // 括号里的那个「。」如果被当成句末，这里会多切出一条来。
  assert.deepEqual(splitReply('他说（好的。）。然后走了。', { maxChars: 8 }), ['他说（好的。）。', '然后走了。']);
});

test('嵌套括号里的句号也不切', () => {
  const long = '啊'.repeat(60) + '（外面（里面。还有）还是）。' + '嗯'.repeat(60);
  const parts = splitReply(long, { maxChars: 70 });
  assert.ok(parts.some((p) => p.includes('（外面（里面。还有）还是）。')), JSON.stringify(parts));
});

test('括号没闭合也不能卡住：照样切成可发的长度', () => {
  const parts = splitReply('啊'.repeat(400) + '（没闭合' + '。' + '后面还有', { max: 4, maxChars: 300 });
  assert.ok(parts.length > 0);
  assert.ok(parts.every((p) => p.length <= 300), `有超长条：${parts.map((p) => p.length)}`);
});

test('嵌套括号也不切', () => {
  assert.deepEqual(splitReply('（外面（里面。还有）还是）。', { maxChars: 200 }), ['（外面（里面。还有）还是）。']);
});

// 合并转发：段里只有一个 id，内容在 get_forward_msg。以前只留「[转发]」两个字，
// 她只能说「转发过来是空的」。
test('认出合并转发的 id', () => {
  assert.equal(forwardIdOf([{ type: 'text', data: { text: '看' } }, { type: 'forward', data: { id: 'abc/==' } }]), 'abc/==');
  assert.equal(forwardIdOf([{ type: 'text', data: { text: '看' } }]), '');
  assert.equal(forwardIdOf([{ type: 'forward', data: {} }]), '');
});

test('把转发里的几条消息压成「谁：说了什么」', () => {
  const nodes = [
    { sender: { nickname: '璃湘' }, message: [{ type: 'text', data: { text: '我为什么要去健身' } }] },
    { sender: { card: '肥鱼' }, message: [{ type: 'text', data: { text: '你想想呗' } }] },
    { sender: { nickname: '璃湘' }, message: [{ type: 'image', data: { file: 'x.jpg' } }] },
  ];
  const out = renderForward(nodes);
  assert.match(out, /「璃湘」说：我为什么要去健身/);
  assert.match(out, /「肥鱼」说：你想想呗/, '有群名片的用群名片');
  assert.match(out, /「璃湘」说：\[图片\]/);
  assert.equal(renderForward([]), '');
  assert.equal(renderForward(null), '');
});

test('转发里的昵称自带冒号：整串都是名字，不能被拆成「谁：说了什么」', () => {
  const nodes = [
    {
      sender: { nickname: '吃货中的战斗机：十香' },
      message: [{ type: 'image', data: { url: 'u1' } }],
    },
  ];
  const out = renderForward(nodes);
  assert.equal(out, '「吃货中的战斗机：十香」说：[图片]');
  assert.match(out, /^「吃货中的战斗机：十香」说：/, '冒号在「」里面，是昵称的一部分');
});

test('转发里的图：取前几张接进看图链路，并标明不是他发的', () => {
  const nodes = [
    { sender: { nickname: '璃湘' }, message: [{ type: 'image', data: { url: 'https://p.qpic.cn/x/1' } }] },
    { sender: { nickname: '璃湘' }, message: [{ type: 'text', data: { text: '看' } }, { type: 'image', data: { file: 'D:/tmp/2.jpg' } }] },
    { sender: { nickname: '璃湘' }, message: [{ type: 'image', data: {} }] },
  ];
  const segs = forwardPicSegments(nodes);
  assert.equal(segs.length, 2, '有 url/文件的才接，没来源的跳过');
  assert.equal(segs[0].data.url, 'https://p.qpic.cn/x/1');
  assert.equal(segs[0].data.forward, true);
  assert.equal(segs[1].data.forward, true);
  assert.equal(forwardPicSegments(nodes, { max: 1 }).length, 1, '最多接几张');
});

test('转发里的图数得清：正文被截断也不影响总数', () => {
  const nodes = [
    { message: [{ type: 'image', data: { url: 'u1' } }, { type: 'image', data: { url: 'u2' } }] },
    { message: [{ type: 'text', data: { text: 'x' } }] },
    { message: [{ type: 'image', data: { url: 'u3' } }] },
  ];
  assert.equal(forwardPicCount(nodes), 3);
  assert.equal(forwardPicCount(null), 0);
  assert.equal(forwardPicSegments(nodes, { max: 2 }).length, 2, '接进链路的最多几张');
});

test('转发里套着的转发：认出里层 id（去重、有上限）', () => {
  const nodes = [
    { message: [{ type: 'forward', data: { id: 'A' } }, { type: 'text', data: { text: 'x' } }] },
    { message: [{ type: 'forward', data: { id: 'B' } }, { type: 'forward', data: { id: 'A' } }] },
    { message: [{ type: 'text', data: { text: 'y' } }] },
  ];
  assert.deepEqual(forwardIds(nodes), ['A', 'B'], '去重，按出现顺序');
  assert.deepEqual(forwardIds(nodes, { max: 1 }), ['A'], '有上限：再深就不是看一眼了');
  assert.deepEqual(forwardIds(null), []);
});

test('转发里套着的转发：有材料就展开，没有材料仍是「[转发]」', () => {
  const nodes = [
    { sender: { nickname: '璃湘' }, message: [{ type: 'text', data: { text: '你看这个' } }, { type: 'forward', data: { id: 'A' } }] },
  ];
  const nested = new Map([['A', '「阿明」说：周末去爬山\n「小红」说：我也去']]);
  const out = renderForward(nodes, { nested });
  assert.match(out, /你看这个/);
  assert.match(out, /里面还转了一条记录/, '要说明那是里层的内容');
  assert.match(out, /「阿明」说：周末去爬山/, '里层的话她要读得到');
  assert.match(out, /「小红」说：我也去/);
  assert.doesNotMatch(out, /\[转发\]/);
  assert.match(renderForward(nodes), /\[转发\]/, '没查里层时保持旧行为');
});

test('转发里的引用消息：能回查就写原文，查不到也留标记', () => {
  const nodes = [
    { sender: { nickname: '阿明' }, message: [{ type: 'reply', data: { id: '9001' } }, { type: 'text', data: { text: '你看这句' } }] },
    { sender: { nickname: '小红' }, message: [{ type: 'reply', data: { id: '9002' } }, { type: 'text', data: { text: '嗯' } }] },
  ];
  const quotes = new Map([['9001', '被引用的原话']]);
  const out = renderForward(nodes, { quotes });
  assert.match(out, /在回复「被引用的原话」/, '查得到的引用要写出原文');
  assert.match(out, /引用了一条消息，原文看不到了/, '查不到的也要留痕迹，不能凭空开始');
  assert.match(out, /你看这句/);
  assert.deepEqual(forwardReplyIds(nodes), ['9001', '9002']);
  assert.deepEqual(forwardReplyIds(nodes, { max: 1 }), ['9001'], '有上限');
  assert.deepEqual(forwardReplyIds(null), []);
});

test('转发文字上限 2000 字：不是整份记录都塞进来', () => {
  const nodes = Array.from({ length: 200 }, (_, i) => ({ sender: { nickname: 'A' }, message: [{ type: 'text', data: { text: `第${i}句：这是一段比较长的聊天内容，用来把两千字的上限顶满。` } }] }));
  const out = renderForward(nodes, { maxNodes: 100, maxChars: 2000 });
  assert.ok(out.length <= 2012, `截在 2000 字左右，实际 ${out.length}`);
  assert.ok(out.length > 1500, '上限提高了：以前 600 字只够写几条');
  assert.match(out, /…（后面还有）$/);
});

test('转发太长会截断，不把整段聊天记录塞进来', () => {
  const nodes = Array.from({ length: 20 }, (_, i) => ({ sender: { nickname: 'A' }, message: [{ type: 'text', data: { text: '第' + i + '句' } }] }));
  const out = renderForward(nodes, { maxNodes: 3, maxChars: 12 });
  assert.ok(out.split('\n').length <= 3, '最多三条');
  assert.match(out, /…（后面还有）$/);
});
