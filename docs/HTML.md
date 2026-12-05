# 自己写版式（HTML 契约）

**不必用我的模板。** 版式是你的表达，这里只规定"怎么让渲染器驱动它"，不规定长什么样。

```js
dyops_render({ html: "<!doctype html>…", scenes: [...], voice: true })
```

给了 `html`（或 `html_path`）就按你的页面渲染，`template` 参数被忽略。

## 唯一要满足的契约

三件事，别的随你：

| 要求 | 说明 |
|---|---|
| 画布 1080×1920 | 竖屏。`html,body{width:1080px;height:1920px;overflow:hidden}` |
| `window.__seek(t)` | 渲染器按时间逐帧调用它，`t` 是秒（0 → 总时长）。你在这里把画面调到 `t` 时刻的样子 |
| `window.__ready = true` | 页面初始化完成后置 true，渲染器等这个标志 |

渲染器每帧只做一件事：`page.evaluate(t => window.__seek(t), t)`。所以 **`__seek` 必须是纯函数**——
同一个 `t` 必须画出同一帧，不能依赖 `requestAnimationFrame`、`Date.now()` 或随机数。
要动，就让动的位置由 `t` 算出来。

## 可以用的注入变量

页面里写这两个占位符，渲染前会被替换：

```html
<script>
const SCENES   = {{SCENES_JSON}};  // [{kicker, title, sub, vo}, ...]
const DURATIONS = {{DURATIONS}};   // [4.36, 5.56, ...] 每屏秒数（由配音长度算出）
const START = []; let acc = 0;
for (const d of DURATIONS) { START.push(acc); acc += d; }
const TOTAL = acc;                 // 总时长
</script>
```

`title` 里的 `<em>` 已被替换成 `\u0001` 标记（不是标签），如果你要按标记上色，
遇到 `\u0001` 就切换高亮状态，把它本身跳过。

## 一个最小骨架

```html
<!doctype html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;width:1080px;height:1920px;overflow:hidden;background:#f6f2e9}
  .s{position:absolute;inset:0;display:flex;align-items:center;padding:120px;
     font:900 110px/1.2 "PingFang SC",sans-serif;color:#171514}
</style></head><body>
<div id="root"></div>
<script>
const SCENES = {{SCENES_JSON}}, DURATIONS = {{DURATIONS}};
const START=[]; let acc=0; for(const d of DURATIONS){START.push(acc); acc+=d;}
const root=document.getElementById('root');
const els=SCENES.map(s=>{const d=document.createElement('div');d.className='s';
  d.textContent=String(s.title||'').replace(/\u0001/g,'');root.appendChild(d);return d;});

window.__seek=function(t){
  let i=0; for(let k=0;k<START.length;k++) if(t>=START[k]) i=k;
  const local=(t-START[i])/DURATIONS[i];
  els.forEach((el,k)=>{
    const own=k===i?local:(k<i?2:-2);
    el.style.display=Math.abs(own)<1.2?'flex':'none';
    el.style.opacity=Math.max(0,Math.min(1,own*8)).toFixed(3);        // 淡入
    el.style.transform=`translateY(${((1-Math.min(1,own*4))*40).toFixed(1)}px)`;
  });
};
window.__seek(0); window.__ready=true;
</script></body></html>
```

把它复制走，随便改配色、字体、构图、动效。

## 参照系（不是规定）

- **亮底更容易被看完**：暖白/浅灰纸底 + 深墨字，实拍内容里最不刺眼。暗底留给悬疑、夜景、科技特写。
- **字号只有两级**：主标题一个尺寸，其余明显小一档。四五种字号会显得没排版。
- **重点靠颜色和留白**，不靠外发光和蓝紫渐变——那是十年前 PPT 的语法。
- **字幕要常驻**：口播类没字幕等于劝退。逐句出现、当前句高亮，比整段静止好。
- **一屏一个意思**：主标题超过 12 字就该拆。

这些是"多数情况更好看"，不是"必须"。你有更好的想法就用你的。

## 现成模板只当起点

```bash
start.cmd templates          # 看有哪些
```

`paper`（暖白纸感，默认）、`editorial`（杂志书摘）、`base-anim`（暗色）。
想改就复制 `templates/paper/template.html` 到自己项目里改，然后用 `html_path` 指过去。
