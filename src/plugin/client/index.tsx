// 远程共享任务插件 client：新建页中间页（remote）+ 侧栏设置页（share）。
import type { PluginUiDefinition } from 'nx-kv/plugin-sdk/client';
import RemotePicker from './RemotePicker.js';
import SharePage from './SharePage.js';
import './style.css';

const definition: PluginUiDefinition = {
  api: '^1',
  icon: 'remote',
  components: { remote: RemotePicker, share: SharePage },
  pages: {
    remote: { title: '从远程任务创建' },
    share: { title: '远程任务' },
  },
  sidebar: [{ id: 'share', label: '远程任务', icon: 'remote', page: 'share', order: 35 }],
};

if (window.NxkvPluginHost) {
  window.NxkvPluginHost.registerPlugin('nx-kv-rt', definition);
} else {
  console.warn('[nx-kv-rt] NxkvPluginHost 未注入，插件 UI 未注册');
}
