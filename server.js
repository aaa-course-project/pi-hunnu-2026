/**
 * P2 Web 服务端 - 提示词模板管理
 * 提供 REST API 和静态文件服务
 */

const express = require('express');
const path = require('path');
const engine = require('./apps/p2/plugins/prompt-library/template-engine');

const app = express();
const PORT = process.env.PORT || 3800;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// 收藏管理（保存在个人设置）
const FAVORITES_FILE = path.join(__dirname, '.pi', 'favorites.json');
function loadFavorites() {
  try {
    return JSON.parse(require('fs').readFileSync(FAVORITES_FILE, 'utf-8'));
  } catch { return []; }
}
function saveFavorites(favs) {
  require('fs').writeFileSync(FAVORITES_FILE, JSON.stringify(favs, null, 2), 'utf-8');
}

// === API 路由 ===

// 获取模板列表（支持搜索）
app.get('/api/templates', (req, res) => {
  try {
    const { q } = req.query;
    let templates = q ? engine.searchTemplates(q) : engine.listTemplates();
    const favorites = loadFavorites();
    templates = templates.map(t => ({
      ...t,
      favorite: favorites.includes(t.name)
    }));
    // 收藏排前面
    templates.sort((a, b) => (b.favorite ? 1 : 0) - (a.favorite ? 1 : 0));
    res.json({ success: true, templates });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 获取单个模板
app.get('/api/templates/:name', (req, res) => {
  try {
    const template = engine.getTemplate(req.params.name);
    if (!template) {
      return res.status(404).json({ success: false, error: '模板不存在' });
    }
    const favorites = loadFavorites();
    template.favorite = favorites.includes(template.name);
    res.json({ success: true, template });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// 创建/更新模板
app.post('/api/templates', (req, res) => {
  try {
    const { name, body, description, overwrite } = req.body;
    if (!name || !body) {
      return res.status(400).json({ success: false, error: '模板名和正文不能为空' });
    }
    
    // 重名检查
    if (engine.templateExists(name) && !overwrite) {
      return res.status(409).json({ success: false, error: '模板已存在，是否覆盖？' });
    }
    
    const template = engine.saveTemplate(name, body, description);
    res.json({ success: true, template });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// 删除模板
app.delete('/api/templates/:name', (req, res) => {
  try {
    engine.deleteTemplate(req.params.name);
    // 从收藏中移除
    const favorites = loadFavorites().filter(f => f !== req.params.name);
    saveFavorites(favorites);
    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// 展开模板（预览）
app.post('/api/templates/:name/expand', (req, res) => {
  try {
    const { args } = req.body;
    const expanded = engine.expandTemplate(req.params.name, args || []);
    res.json({ success: true, expanded });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// 切换收藏
app.post('/api/templates/:name/favorite', (req, res) => {
  try {
    const { favorite } = req.body;
    let favorites = loadFavorites();
    if (favorite && !favorites.includes(req.params.name)) {
      favorites.push(req.params.name);
    } else if (!favorite) {
      favorites = favorites.filter(f => f !== req.params.name);
    }
    saveFavorites(favorites);
    res.json({ success: true, favorites });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`✅ P2 Web 模板管理服务已启动: http://localhost:${PORT}`);
  console.log(`📁 模板目录: ${engine.PROMPTS_DIR}`);
});