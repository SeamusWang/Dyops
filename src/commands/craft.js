'use strict';
/**
 * craft —— 技法库检索与分镜评审。
 *
 *   dyops craft list                 看有哪些类别
 *   dyops craft search "开头"         按情境取技法
 *   dyops craft review <script.json>  给分镜打分并指出问题
 */
const fs = require('fs');
const path = require('path');
const { log } = require('../util');
const craft = require('../craft');

function printHits(hits) {
  if (!hits.length) {
    log.warn('没找到匹配的技法，换个词试试（开头/节奏/字幕/声音/结尾/平台）');
    return;
  }
  for (const h of hits) {
    console.log(`\n  【${h.cat}】${h.name}`);
    console.log(`    怎么做：${h.how}`);
    console.log(`    例子：  ${h.example}`);
    console.log(`    别这样：${h.avoid}`);
  }
  console.log('');
}

function printReview(r) {
  log.title(`评审：${r.score} 分 — ${r.summary}`);
  if (r.passed.length) {
    console.log('\n  通过：');
    for (const p of r.passed) console.log(`    ✓ ${p}`);
  }
  if (r.issues.length) {
    const tag = { error: '✗ 必须改', warn: '! 建议改', tip: '· 可以更好' };
    console.log('\n  问题：');
    for (const i of r.issues) {
      console.log(`    ${tag[i.level] || i.level}  ${i.msg}`);
      console.log(`               → ${i.fix}${i.craft ? `（技法 ${i.craft}）` : ''}`);
    }
  }
  console.log('');
}

async function main(args) {
  const sub = args[0] || 'list';

  if (sub === 'list') {
    const byCat = craft.list();
    log.title(`技法库（${craft.KB.length} 条）`);
    for (const [cat, items] of Object.entries(byCat)) {
      console.log(`\n  ${cat}（${items.length}）`);
      console.log('    ' + items.map((i) => i.name).join(' · '));
    }
    console.log('');
    log.dim('用 dyops craft search "<情境>" 取具体做法');
    return 0;
  }

  if (sub === 'search') {
    const q = args.slice(1).filter((a) => !a.startsWith('--')).join(' ');
    const kIdx = args.indexOf('--k');
    const k = kIdx >= 0 ? Number(args[kIdx + 1]) : 5;
    const r = craft.search(q, { k });
    log.title(`技法检索：${q || '（全部）'}`);
    printHits(r.hits);
    return 0;
  }

  if (sub === 'review') {
    const file = args[1];
    if (!file) {
      log.err('用法：dyops craft review <script.json>   （JSON：{scenes:[...], platform:"douyin"}）');
      return 1;
    }
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const r = craft.review(data.scenes || data, { platform: data.platform || 'douyin' });
    printReview(r);
    return r.score >= 65 ? 0 : 1;
  }

  log.info('用法：dyops craft <list|search|review>');
  return 1;
}

module.exports = { main, printReview, printHits };
