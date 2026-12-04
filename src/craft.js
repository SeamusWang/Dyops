'use strict';
/**
 * 技法库：搜索 + 评审。
 *
 * 为什么不是一份长文档：把 40 条技法全塞进上下文，每次几万 token，
 * agent 反而记不住重点。这里做成"按需检索 + 可执行检查"：
 *   - search：按情境取 3~5 条，每条 60 字以内
 *   - review：对分镜做规则检查，指出具体哪一屏违反了哪条技法
 */
const KB = require('./craft/kb.json');

const CATS = [...new Set(KB.map((e) => e.cat))];

function trim(entry) {
  return {
    id: entry.id,
    cat: entry.cat,
    name: entry.name,
    how: entry.how,
    example: entry.example,
    avoid: entry.avoid,
  };
}

/**
 * 关键词检索。返回 {hits:[...], total}
 * 打分：name 命中 3 分，tags 2 分，when/how 1 分。
 */
function search(query, { k = 5, cat = null, platform = null } = {}) {
  const q = String(query || '').toLowerCase().trim();
  const words = q.split(/[\s,，、]+/).filter(Boolean);

  let pool = KB;
  if (cat) pool = pool.filter((e) => e.cat === cat);
  if (platform) pool = pool.filter((e) => !e.platforms || e.platforms.includes(platform));

  if (!words.length) {
    return { hits: pool.slice(0, k).map(trim), total: pool.length };
  }

  const scored = pool.map((e) => {
    let score = 0;
    const name = e.name.toLowerCase();
    const tags = (e.tags || []).join(' ').toLowerCase();
    const body = `${e.when} ${e.how} ${e.example} ${e.avoid}`.toLowerCase();
    for (const w of words) {
      if (name.includes(w)) score += 3;
      if (tags.includes(w)) score += 2;
      if (body.includes(w)) score += 1;
    }
    return { e, score };
  });

  const hits = scored
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, k)
    .map((x) => trim(x.e));

  return { hits, total: hits.length };
}

function list({ cat = null } = {}) {
  const pool = cat ? KB.filter((e) => e.cat === cat) : KB;
  const byCat = {};
  for (const e of pool) (byCat[e.cat] = byCat[e.cat] || []).push({ id: e.id, name: e.name });
  return byCat;
}

/* ────────────────────── 评审 ────────────────────── */

const HOOK_WORDS = ['不是', '别再', '为什么', '凭什么', '错了', '真相', '反常识', '？', '?', '别', '竟然', '问题', '没人看', '起不来'];
// 中文数字也算"具体"，否则「剪了三个月」这种处境点名会被漏判
const CN_NUM = /[一二三四五六七八九十百千万]/;
const SITUATION = /(剪了|做了|玩了|写了|拍了|发了几|坚持了)[一二三四五六七八九十百千\d]+/;
const CTA_WORDS = ['所以', '记住', '下次', '你会', '试试', '先做', '先剪', '别再', '从现在', '再谈'];

// 一眼就是 AI 写的词，出现就说明没改口语
const AI_TONE = ['其实', '本质上', '换句话说', '首先', '其次', '再次', '综上', '不仅', '而且', '值得注意', '让我们', '总而言之', '总的来说', '在一定程度上', '深刻地', '蕴含着'];
// 书面语，口播时很别扭
const BOOKISH = ['进行', '实现', '具有', '从而', '进而', '基于', '针对', '通过', '以及', '予以', '加以'];

function plainLen(s) {
  return String(s || '').replace(/<[^>]+>/g, '').replace(/\s/g, '').length;
}

function sceneSeconds(sc, fallback = 3) {
  if (sc.voDuration) return sc.voDuration + 0.6;
  if (sc.seconds) return sc.seconds;
  if (sc.vo) return plainLen(sc.vo) / 4.5 + 0.6; // 4.5 字/秒
  return fallback;
}

/**
 * 对分镜做技法检查。
 * @param {Array} scenes [{kicker,title,sub,vo,voDuration,seconds}]
 * @param {object} opts {platform, totalSeconds}
 * @returns {score, issues[], passed[], summary}
 */
/**
 * 内容红线：命中直接判死，不参与打分。
 * 政治/国家类内容一律不碰 —— 这类东西没有「改一改还能用」，只有「不做」。
 */
const FORBIDDEN_DEFAULT = ['政治', '国家领导人', '党政机关', '国旗国徽', '民族宗教', '涉政事件', '军事冲突', '领土争议'];

function checkForbidden(scenes, forbidden = FORBIDDEN_DEFAULT) {
  const text = (Array.isArray(scenes) ? scenes : [])
    .map((s) => `${s.title || ''}${s.sub || ''}${s.vo || ''}${s.kicker || ''}`)
    .join(' ')
    .replace(/<[^>]+>/g, '');
  const hits = (forbidden || []).filter((w) => w && text.includes(w));
  if (!hits.length) return null;
  return {
    score: 0,
    hardBlock: true,
    issues: [
      {
        level: 'error',
        id: 'forbidden-topic',
        msg: `命中内容红线：${hits.join('、')}`,
        fix: '这类内容不做，换题。不要试图改写规避——换一个完全无关的方向。',
      },
    ],
    passed: [],
    summary: '不可创作：涉及政治/国家类红线',
  };
}

function review(scenes, { platform = 'douyin', totalSeconds = null, forbidden = null } = {}) {
  const issues = [];
  const passed = [];
  const add = (level, id, msg, fix, craft) => issues.push({ level, id, msg, fix, craft });

  const blocked = checkForbidden(scenes, forbidden || FORBIDDEN_DEFAULT);
  if (blocked) return blocked;

  if (!Array.isArray(scenes) || !scenes.length) {
    return { score: 0, issues: [{ level: 'error', id: 'empty', msg: '没有分镜', fix: '至少给 2 个场景' }], passed, summary: '空' };
  }

  // 1. 开头钩子
  const first = scenes[0];
  const head = `${first.title || ''} ${first.sub || ''} ${first.kicker || ''}`;
  const hasHook =
    HOOK_WORDS.some((w) => head.includes(w)) ||
    /\d/.test(head) ||
    SITUATION.test(head) ||
    (CN_NUM.test(head) && head.length >= 6);
  if (hasHook) passed.push('首屏有钩子特征');
  else add('error', 'hook', '首屏没有钩子（无反常识/数字/提问/点名）', '把结论提到第一句，例如「X 难的其实不是 A，是 B」', 'hook-contrarian');

  if (/大家好|我是|今天我们来|这个视频/.test(head)) {
    add('error', 'intro', '开头是自我介绍/铺垫，前 3 秒会掉人', '直接从内容第一句开始', 'hook-contrarian');
  }

  // 2. 单屏字数
  scenes.forEach((s, i) => {
    const tl = plainLen(s.title);
    const sl = plainLen(s.sub);
    if (tl > 20) add('error', `title-len-${i}`, `第 ${i + 1} 屏标题 ${tl} 字，超过 20`, '拆成两屏，或砍到 14 字以内', 'sub-no-wall');
    if (sl > 45) add('warn', `sub-len-${i}`, `第 ${i + 1} 屏副标题 ${sl} 字，手机上读不完`, '压到 30 字内，细节留给口播', 'sub-ten-chars');
    if (tl + sl > 60) add('warn', `wall-${i}`, `第 ${i + 1} 屏文字总量 ${tl + sl} 字，像文字墙`, '一屏一个信息点', 'sub-no-wall');
  });

  // 3. 单屏时长（阈值要和 TTS 实际语速对齐：中文 ~4.5 字/秒，一句 35 字就是 8 秒）
  scenes.forEach((s, i) => {
    const d = sceneSeconds(s);
    if (d < 1.6) add('warn', `dur-short-${i}`, `第 ${i + 1} 屏只有 ${d.toFixed(1)} 秒，来不及看清`, '加到 2 秒以上', 'pace-one-line');
    if (d > 10) {
      const sentences = String(s.vo || '').split(/[。！？!?]/).filter((x) => x.trim()).length;
      add(
        'warn',
        `dur-long-${i}`,
        `第 ${i + 1} 屏 ${d.toFixed(1)} 秒${sentences > 1 ? `（${sentences} 句）` : ''}，偏拖`,
        sentences > 1 ? '拆成两屏，每屏一句' : '删掉半句，或让 TTS 说快一点',
        'pace-one-line'
      );
    }
  });

  // 4. 总时长
  const total = totalSeconds || scenes.reduce((a, s) => a + sceneSeconds(s), 0);
  if (platform === 'douyin' || platform === 'kuaishou') {
    if (total > 90) add('warn', 'total', `总时长 ${total.toFixed(0)} 秒，短视频偏长`, '压到 45 秒以内起量更快', 'plat-vertical');
    if (total < 10) add('warn', 'total', `总时长 ${total.toFixed(0)} 秒，太短`, '至少 12 秒，否则信息量不够', 'plat-vertical');
  }

  // 5. 配音
  const hasVo = scenes.some((s) => String(s.vo || '').trim());
  if (!hasVo) add('warn', 'no-voice', '没有口播台词，纯字卡容易被判低质', '给每屏写 vo，用 voice=true 配音', 'aud-rhythm');
  else {
    const rates = scenes
      .filter((s) => String(s.vo || '').trim() && s.voDuration)
      .map((s) => plainLen(s.vo) / s.voDuration);
    if (rates.length) {
      const avg = rates.reduce((a, b) => a + b, 0) / rates.length;
      if (avg > 6.5) add('warn', 'rate-fast', `语速 ${avg.toFixed(1)} 字/秒，偏快`, '拆句或降 TTS 语速', 'aud-rhythm');
      if (avg < 2.5) add('warn', 'rate-slow', `语速 ${avg.toFixed(1)} 字/秒，偏慢`, '精简台词', 'aud-rhythm');
      else passed.push(`语速 ${avg.toFixed(1)} 字/秒（合理）`);
    }
  }

  // 6. 结尾
  const last = scenes[scenes.length - 1];
  const tail = `${last.title || ''} ${last.sub || ''} ${last.vo || ''}`;
  if (/感谢观看|记得点赞|求关注|点赞关注/.test(tail)) {
    add('warn', 'end-thanks', '结尾是客套话，最后 3 秒会掉完播', '换成一句可被记住的结论', 'end-no-thanks');
  }
  if (CTA_WORDS.some((w) => tail.includes(w))) passed.push('结尾有落点');
  else add('tip', 'end-weak', '结尾没有落点，观众记不住', '最后一屏放一句能被引用的话', 'end-quote');

  // 7. 节奏单调
  let sameRun = 1;
  for (let i = 1; i < scenes.length; i++) {
    if (plainLen(scenes[i].title) === plainLen(scenes[i - 1].title)) sameRun++;
    else sameRun = 1;
    if (sameRun >= 4) {
      add('tip', 'mono', `第 ${i - 1}~${i + 1} 屏字数完全一致，节奏太平`, '让屏与屏之间字数/时长有变化', 'pace-build');
      break;
    }
  }

  // 8. 高亮数量
  const emCount = scenes.reduce((a, s) => a + (String(s.title || '').match(/<em>/g) || []).length, 0);
  if (emCount > 3) add('tip', 'over-highlight', `全片高亮 ${emCount} 处，等于没有重点`, '砍到 1~2 处', 'sub-highlight');

  // 9. 文案的自然度（AI 腔、书面语、长句）
  scenes.forEach((s, i) => {
    const text = `${s.title || ''}${s.sub || ''}${s.vo || ''}`.replace(/<[^>]+>/g, '');
    const hitAi = AI_TONE.filter((w) => text.includes(w));
    const hitBook = BOOKISH.filter((w) => text.includes(w));

    if (hitAi.length) {
      add(
        'warn',
        `ai-tone-${i}`,
        `第 ${i + 1} 屏有 AI 腔：${hitAi.slice(0, 3).join('、')}`,
        '这些词删掉，句子直接说；念一遍拗口就是没改',
        'copy-no-ai-tone'
      );
    }
    if (hitBook.length >= 2) {
      add(
        'tip',
        `bookish-${i}`,
        `第 ${i + 1} 屏书面语偏多：${hitBook.slice(0, 3).join('、')}`,
        '换成口语动词，比如「进行优化」→「改一改」',
        'copy-plain'
      );
    }
    // 口播的最小单位是"分句"：逗号处可以换气，整句长一点没关系
    const clauses = String(s.vo || '')
      .split(/[。！？!?；;，,]/)
      .map((x) => x.trim())
      .filter(Boolean);
    const long = clauses.filter((x) => plainLen(x) > 18);
    if (long.length) {
      add(
        'warn',
        `long-sentence-${i}`,
        `第 ${i + 1} 屏有 ${long.length} 个分句超过 18 字，念起来会赶`,
        '在语义完整的地方断句，一句话一件事',
        'copy-short-sentence'
      );
    }
  });

  // 10. 抽象词密度（道理说得太空）
  const allText = scenes.map((s) => `${s.title || ''}${s.sub || ''}${s.vo || ''}`).join('');
  const hasNumber = /\d/.test(allText);
  if (!hasNumber && allText.length > 40) {
    add('tip', 'no-number', '全片没有一个具体数字，全是道理', '加一个可验证的数字或时长', 'copy-concrete');
  }

  // 计分
  const penalty = issues.reduce((a, i) => a + (i.level === 'error' ? 18 : i.level === 'warn' ? 9 : 4), 0);
  const score = Math.max(0, 100 - penalty);

  const summary =
    score >= 85 ? '可以直接做' : score >= 65 ? '能发，但有明显可改的地方' : score >= 40 ? '问题不少，建议重写脚本' : '结构不成立，重写';

  return { score, issues, passed, summary, total_seconds: Number(total.toFixed(1)), platform };
}

module.exports = { search, list, review, checkForbidden, FORBIDDEN_DEFAULT, CATS, KB };
