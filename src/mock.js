'use strict';
/**
 * 开发用假数据。**只在 DYOPS_MOCK=1 时启用，发行版默认关闭。**
 *
 * 用途：没有接入平台数据回收时，先让看板的数据分析页有东西可看，
 * 验证图表与交互。所有数字都标了 mock，不会和真实数据混在一起。
 */
const on = () => process.env.DYOPS_MOCK === '1';

function mockWorks(platform = 'all', days = 7) {
  const platforms = platform === 'all' ? ['kuaishou', 'douyin'] : [platform];
  const niches = ['AI工具', '效率办公', '副业赚钱'];
  const works = [];
  let seed = 42;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  for (let i = 0; i < 18; i++) {
    const pf = platforms[i % platforms.length];
    const at = new Date(Date.now() - Math.floor(rnd() * days * 86400000));
    const views = Math.floor(800 + rnd() * 24000);
    works.push({
      platform: pf,
      mock: true,
      id: `mock-${i}`,
      title: `示例作品 ${i + 1}`,
      niche: niches[i % niches.length],
      published_at: at.toISOString(),
      views,
      likes: Math.floor(views * (0.02 + rnd() * 0.04)),
      comments: Math.floor(views * 0.004),
      shares: Math.floor(views * 0.003),
      followers_delta: Math.floor(rnd() * 60),
      avg_watch_s: Number((6 + rnd() * 10).toFixed(1)),
      bounce_2s: Number((18 + rnd() * 20).toFixed(1)),
      complete_5s: Number((40 + rnd() * 30).toFixed(1)),
      ctr: Number((4 + rnd() * 6).toFixed(2)),
    });
  }
  return works;
}

function mockAccount(platform = 'kuaishou') {
  return {
    platform,
    mock: true,
    name: '演示账号',
    followers: 12843,
    followers_delta: 176,
    at: new Date().toISOString(),
  };
}

module.exports = { on, mockWorks, mockAccount };
