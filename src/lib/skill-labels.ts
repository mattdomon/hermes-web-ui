const CATEGORY_LABELS_ZH: Record<string, string> = {
  apple: 'Apple',
  'autonomous-ai-agents': '自主 AI Agent',
  creative: '创意创作',
  'data-science': '数据科学',
  debugging: '调试',
  devops: 'DevOps',
  email: '邮件',
  gaming: '游戏',
  github: 'GitHub',
  'hermes-evolution': 'Hermes 自进化',
  leisure: '生活服务',
  mcp: 'MCP',
  media: '媒体内容',
  mlops: 'MLOps',
  'note-taking': '笔记',
  'openclaw-imports': 'OpenClaw 导入',
  productivity: '效率工具',
  'red-teaming': '红队测试',
  research: '研究',
  'smart-home': '智能家居',
  'social-media': '社交媒体',
  'software-development': '软件开发',
}

const SKILL_LABELS_ZH: Record<string, string> = {
  'apple-notes': 'Apple 备忘录',
  'apple-reminders': 'Apple 提醒事项',
  findmy: '查找',
  imessage: 'iMessage',
  'claude-code': 'Claude Code',
  codex: 'Codex',
  'hermes-agent': 'Hermes Agent',
  opencode: 'OpenCode',
  'architecture-diagram': '架构图',
  'ascii-art': 'ASCII 艺术',
  'ascii-video': 'ASCII 视频',
  'creative-ideation': '创意构思',
  excalidraw: 'Excalidraw',
  dogfood: 'Dogfood 测试',
  'manim-video': 'Manim 视频',
  p5js: 'p5.js',
  'popular-web-designs': '流行网页设计',
  'songwriting-and-ai-music': '写歌与 AI 音乐',
  'jupyter-live-kernel': 'Jupyter 实时内核',
  'hermes-web-ui-debugging': 'Hermes Web UI 调试',
  'hermes-agent-web-ui-navigation': 'Hermes Agent Web UI 导航',
  'webhook-subscriptions': 'Webhook 订阅',
  himalaya: 'Himalaya 邮件',
  'minecraft-modpack-server': 'Minecraft 整合包服务器',
  'pokemon-player': 'Pokemon 玩家',
  'codebase-inspection': '代码库巡检',
  'github-auth': 'GitHub 认证',
  'github-code-review': 'GitHub 代码评审',
  'github-issues': 'GitHub Issues',
  'github-pr-workflow': 'GitHub PR 工作流',
  'github-repo-management': 'GitHub 仓库管理',
  'find-nearby': '查找附近',
  mcporter: 'MCP 迁移',
  'native-mcp': '原生 MCP',
  'gif-search': 'GIF 搜索',
  heartmula: 'Heartmula',
  songsee: 'Songsee',
  'youtube-content': 'YouTube 内容',
  'huggingface-hub': 'Hugging Face Hub',
  obsidian: 'Obsidian',
  'chrome-devtools-mcp': 'Chrome DevTools MCP',
  'google-workspace': 'Google Workspace',
  linear: 'Linear',
  'nano-pdf': 'Nano PDF',
  notion: 'Notion',
  'ocr-and-documents': 'OCR 与文档',
  powerpoint: 'PowerPoint',
  godmode: 'God Mode',
  arxiv: 'arXiv',
  blogwatcher: '博客监测',
  'llm-wiki': 'LLM Wiki',
  polymarket: 'Polymarket',
  'research-paper-writing': '论文写作',
  openhue: 'OpenHue',
  xitter: 'X / Twitter',
  plan: '计划',
  'requesting-code-review': '请求代码评审',
  'subagent-driven-development': '子 Agent 驱动开发',
  'systematic-debugging': '系统化调试',
  'test-driven-development': '测试驱动开发',
  'writing-plans': '编写计划',
}

function titleCaseFromSlug(value: string): string {
  return value
    .replace(/\.disabled/g, '')
    .split('-')
    .filter(Boolean)
    .map(part => {
      if (/^[a-z]+$/i.test(part) && part.length <= 4) return part.toUpperCase()
      return part.charAt(0).toUpperCase() + part.slice(1)
    })
    .join(' ')
}

export function getSkillCategoryLabel(name: string, locale?: string): string {
  if (locale?.startsWith('zh')) {
    return CATEGORY_LABELS_ZH[name] || titleCaseFromSlug(name)
  }
  return titleCaseFromSlug(name)
}

export function getSkillLabel(
  name: string,
  locale?: string,
  displayNames?: { display_name?: string; display_name_zh?: string },
): string {
  if (locale?.startsWith('zh') && displayNames?.display_name_zh) {
    return displayNames.display_name_zh
  }
  if (displayNames?.display_name) {
    return displayNames.display_name
  }
  if (locale?.startsWith('zh')) {
    return SKILL_LABELS_ZH[name] || titleCaseFromSlug(name)
  }
  return titleCaseFromSlug(name)
}
