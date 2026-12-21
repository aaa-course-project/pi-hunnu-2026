/**
 * pi CLI - 模板调用入口
 * 沿用内置模板入口，通过 .pi/prompts/*.md 共享模板
 * 
 * 用法:
 *   node packages/coding-agent/src/cli.js /review Login.vue 性能
 *   node packages/coding-agent/src/cli.js --list
 */

const fs = require('fs');
const path = require('path');
const engine = require('../../../apps/p2/plugins/prompt-library/template-engine');

const PROMPTS_DIR = engine.PROMPTS_DIR;

function showHelp() {
  console.log(`
pi CLI - 提示词模板调用

用法:
  node packages/coding-agent/src/cli.js /<模板名> [参数1] [参数2] ...
  node packages/coding-agent/src/cli.js --list          列出所有可用模板
  node packages/coding-agent/src/cli.js --info <模板名> 查看模板详情
  node packages/coding-agent/src/cli.js --help          显示帮助

示例:
  node packages/coding-agent/src/cli.js /review Login.vue 性能
  node packages/coding-agent/src/cli.js /review src/api.ts 安全

模板目录: ${PROMPTS_DIR}
`);
}

function listTemplates() {
  const templates = engine.listTemplates();
  if (templates.length === 0) {
    console.log('暂无模板。请在 .pi/prompts/ 目录下创建 .md 文件。');
    return;
  }
  
  console.log('📝 可用模板:\n');
  templates.forEach(t => {
    const params = t.params.map(p => `$${p.index}(${p.hint})`).join(' ');
    console.log(`  /${t.name} ${params ? '[' + params + ']' : ''}`);
    if (t.description) console.log(`    ${t.description}`);
  });
  console.log(`\n共 ${templates.length} 个模板`);
}

function showInfo(name) {
  const template = engine.getTemplate(name);
  if (!template) {
    console.error(`❌ 模板 ${name} 不存在`);
    process.exit(1);
  }
  
  console.log(`\n📄 模板: ${template.name}`);
  console.log(`📁 文件: ${template.filename}`);
  if (template.description) console.log(`📝 描述: ${template.description}`);
  
  if (template.params.length > 0) {
    console.log('\n参数:');
    template.params.forEach(p => {
      console.log(`  $${p.index} - ${p.hint}`);
    });
  }
  
  console.log('\n正文:');
  console.log('---');
  console.log(template.body);
  console.log('---');
}

function expandAndRun(templateName, args) {
  try {
    const expanded = engine.expandTemplate(templateName, args);
    console.log(expanded);
  } catch (err) {
    console.error(`❌ ${err.message}`);
    process.exit(1);
  }
}

// === 主入口 ===
const argv = process.argv.slice(2);

if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
  showHelp();
} else if (argv[0] === '--list' || argv[0] === '-l') {
  listTemplates();
} else if (argv[0] === '--info') {
  if (!argv[1]) {
    console.error('❌ 请指定模板名');
    process.exit(1);
  }
  showInfo(argv[1]);
} else if (argv[0].startsWith('/')) {
  // 模板调用: /review arg1 arg2
  const cmd = argv[0].slice(1); // 去掉 /
  const args = argv.slice(1);
  expandAndRun(cmd, args);
} else {
  console.error(`❌ 未知命令: ${argv[0]}`);
  console.log('输入 --help 查看用法');
  process.exit(1);
}