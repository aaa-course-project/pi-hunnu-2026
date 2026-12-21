/**
 * 提示词模板管理 - P2 Web 风格版本
 * 匹配 P2 Web 原版 UI：深色主题、elanor 设计系统风格
 */

const fs = require('fs');
const path = require('path');

const PROMPTS_DIR = path.join(process.cwd(), '.pi', 'prompts');

// 确保目录存在
function ensurePromptsDir() {
  if (!fs.existsSync(PROMPTS_DIR)) {
    fs.mkdirSync(PROMPTS_DIR, { recursive: true });
  }
}

/**
 * 安全文件名验证
 */
function isValidTemplateName(name) {
  if (!name || typeof name !== 'string') return false;
  if (!/^[\w\u4e00-\u9fa5-]+$/.test(name)) return false;
  if (name.includes('..') || name.includes('/') || name.includes('\\')) return false;
  return true;
}

/**
 * 从Markdown模板中提取参数信息
 */
function extractParams(content) {
  const params = [];
  const seen = new Set();
  const regex = /\$(\d+)([a-zA-Z_\u4e00-\u9fa5]*)/g;
  let match;
  while ((match = regex.exec(content)) !== null) {
    const index = parseInt(match[1], 10);
    const hint = match[2] || `参数${match[1]}`;
    if (!seen.has(index)) {
      seen.add(index);
      params.push({ index, hint });
    }
  }
  params.sort((a, b) => a.index - b.index);
  return params;
}

/**
 * 解析模板文件头部元数据
 */
function parseTemplateMeta(raw) {
  const lines = raw.split('\n');
  const meta = { params: [], description: '' };
  let inFrontmatter = false;
  let contentStart = 0;

  if (lines[0] && lines[0].trim() === '---') {
    inFrontmatter = true;
    for (let i = 1; i < lines.length; i++) {
      if (lines[i].trim() === '---') {
        contentStart = i + 1;
        const fm = lines.slice(1, i).join('\n');
        const descMatch = fm.match(/description:\s*(.+)/);
        if (descMatch) meta.description = descMatch[1].trim();
        const hintMatch = fm.match(/argument-hint:\s*(.+)/);
        if (hintMatch) {
          const hints = hintMatch[1].split(',');
          hints.forEach((h, idx) => {
            const [key, val] = h.split(':').map(s => s.trim());
            meta.params.push({ index: idx + 1, hint: val || key || `参数${idx + 1}` });
          });
        }
        break;
      }
    }
  }

  const body = lines.slice(contentStart).join('\n').trim();
  
  if (meta.params.length === 0) {
    meta.params = extractParams(body);
  }

  return { meta, body };
}

/**
 * 获取模板列表
 */
function listTemplates() {
  ensurePromptsDir();
  const files = fs.readdirSync(PROMPTS_DIR).filter(f => f.endsWith('.md'));
  
  return files.map(file => {
    const fullPath = path.join(PROMPTS_DIR, file);
    const stat = fs.lstatSync(fullPath);
    if (stat.isSymbolicLink()) return null;
    
    const raw = fs.readFileSync(fullPath, 'utf-8');
    const name = file.replace(/\.md$/, '');
    const { meta, body } = parseTemplateMeta(raw);
    
    return {
      name,
      filename: file,
      params: meta.params,
      description: meta.description,
      body,
      createdAt: stat.birthtime || stat.mtime,
      updatedAt: stat.mtime
    };
  }).filter(Boolean);
}

/**
 * 获取单个模板
 */
function getTemplate(name) {
  if (!isValidTemplateName(name)) {
    throw new Error('模板名不合法');
  }
  const filePath = path.join(PROMPTS_DIR, `${name}.md`);
  if (!fs.existsSync(filePath)) return null;
  
  const stat = fs.lstatSync(filePath);
  if (stat.isSymbolicLink()) throw new Error('拒绝符号链接');
  
  const raw = fs.readFileSync(filePath, 'utf-8');
  const { meta, body } = parseTemplateMeta(raw);
  
  return {
    name,
    filename: `${name}.md`,
    params: meta.params,
    description: meta.description,
    body,
    createdAt: stat.birthtime || stat.mtime,
    updatedAt: stat.mtime
  };
}

/**
 * 创建或更新模板
 */
function saveTemplate(name, body, description) {
  if (!isValidTemplateName(name)) {
    throw new Error('模板名不合法，只允许字母、数字、下划线、连字符和中文');
  }
  
  ensurePromptsDir();
  const filePath = path.join(PROMPTS_DIR, `${name}.md`);
  
  if (fs.existsSync(filePath)) {
    const stat = fs.lstatSync(filePath);
    if (stat.isSymbolicLink()) throw new Error('拒绝覆盖符号链接');
  }
  
  let content = '';
  if (description) {
    content += `---\ndescription: ${description}\n`;
    const params = extractParams(body);
    if (params.length > 0) {
      const hints = params.map(p => `${p.index}:${p.hint}`).join(',');
      content += `argument-hint: ${hints}\n`;
    }
    content += `---\n\n`;
  }
  content += body;
  
  fs.writeFileSync(filePath, content, 'utf-8');
  return getTemplate(name);
}

/**
 * 删除模板
 */
function deleteTemplate(name) {
  if (!isValidTemplateName(name)) {
    throw new Error('模板名不合法');
  }
  const filePath = path.join(PROMPTS_DIR, `${name}.md`);
  if (!fs.existsSync(filePath)) {
    throw new Error('模板不存在');
  }
  
  const stat = fs.lstatSync(filePath);
  if (stat.isSymbolicLink()) throw new Error('拒绝删除符号链接');
  
  fs.unlinkSync(filePath);
  return { success: true };
}

/**
 * 检查模板是否已存在
 */
function templateExists(name) {
  const filePath = path.join(PROMPTS_DIR, `${name}.md`);
  return fs.existsSync(filePath) && !fs.lstatSync(filePath).isSymbolicLink();
}

/**
 * 展开模板
 */
function expandTemplate(name, args) {
  const template = getTemplate(name);
  if (!template) {
    throw new Error(`模板 ${name} 不存在`);
  }
  
  let expanded = template.body;
  
  for (let i = 0; i < template.params.length; i++) {
    const param = template.params[i];
    const value = args[i] !== undefined ? args[i] : `[${param.hint}]`;
    const regex = new RegExp(`\\$${param.index}[a-zA-Z_\\u4e00-\\u9fa5]*`, 'g');
    expanded = expanded.replace(regex, value);
  }
  
  return expanded;
}

/**
 * 搜索模板
 */
function searchTemplates(query) {
  const templates = listTemplates();
  if (!query) return templates;
  
  const q = query.toLowerCase();
  return templates.filter(t => 
    t.name.toLowerCase().includes(q) || 
    t.body.toLowerCase().includes(q) ||
    (t.description && t.description.toLowerCase().includes(q))
  );
}

module.exports = {
  isValidTemplateName,
  extractParams,
  listTemplates,
  getTemplate,
  saveTemplate,
  deleteTemplate,
  templateExists,
  expandTemplate,
  searchTemplates,
  PROMPTS_DIR
};