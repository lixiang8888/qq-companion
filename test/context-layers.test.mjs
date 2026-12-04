// 三层上下文：共享 / 私域 / 决策。纯拼装，不读盘。
import test from 'node:test';
import assert from 'node:assert/strict';
import { LAYER_TITLES, composeLayers, decideTurnLine } from '../src/context-layers.js';

test('三层：按共享→私域→决策排，空层不出现', () => {
  const t = composeLayers({
    shared: '你们昨天约了看电影',
    private: '你在看《放开那个女巫》第三百五十八章',
    decision: '他卡住了：先解释',
  });
  const iSh = t.indexOf(LAYER_TITLES.shared);
  const iPr = t.indexOf(LAYER_TITLES.private);
  const iDe = t.indexOf(LAYER_TITLES.decision);
  assert.ok(iSh >= 0 && iPr > iSh && iDe > iPr, t);
  assert.match(t, /约了看电影/);
  assert.match(t, /别当成共同记忆/, '私域层要交代「别当成共同记忆」');

  assert.equal(composeLayers({}), '', '什么都没有就是空串');
  assert.equal(composeLayers({ private: '只有书' }), `${LAYER_TITLES.private}\n只有书`, '空层不占标题');
});

test('决策层：他卡住/要故事/他状态低/还有问题没答，各一句；没事就不加噪音', () => {
  assert.match(decideTurnLine({ situations: ['confused'] }), /只解释/);
  assert.match(decideTurnLine({ situations: ['story'] }), /不是念你在读的那本书/);
  assert.match(decideTurnLine({ situations: ['soothe'] }), /先接住他/);
  assert.match(decideTurnLine({ pending: ['他问你生日几号'] }), /先答那句/);
  assert.equal(decideTurnLine({ situations: ['long'] }), '', '没有特别要改的就不多一句');
  assert.equal(decideTurnLine({}), '');
});
