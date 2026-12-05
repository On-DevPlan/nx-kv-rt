#!/usr/bin/env node
// nx-kv-rt CLI：serve / status / group / token / entry。
//
// 部署形状：一台服务器（或 docker）跑 `nx-kv-rt serve --auth oidc --oidc-issuer … --oidc-client-id …`，
// 面板做 OIDC 统一登录；插件与脚本用 `nx-kv-rt token add` 签发的接入令牌（PAT）调 API。
import './quiet.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { RtStore, rtHomeFromEnv } from './store.js';
import { RtServer, readConfigFile, writeConfigFile } from './server.js';

interface Args {
  _: string[];
  port: number;
  home: string;
  auth: string;
  oidcIssuer: string;
  oidcClientId: string;
  group: string;
  title: string;
  text: string;
  image: string[];
  name: string;
}

function parseArgs(argv: string[]): Args {
  const out: Args = {
    _: [],
    port: 0,
    home: '',
    auth: '',
    oidcIssuer: '',
    oidcClientId: '',
    group: '',
    title: '',
    text: '',
    image: [],
    name: '',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const key = (k: keyof Args) => {
      const v = argv[++i];
      if (v === undefined) {
        console.error(`缺少参数值: ${a}`);
        process.exit(2);
      }
      (out[k] as string) = v;
    };
    if (a === '--port') key('port');
    else if (a === '--home') key('home');
    else if (a === '--auth') key('auth');
    else if (a === '--oidc-issuer') key('oidcIssuer');
    else if (a === '--oidc-client-id') key('oidcClientId');
    else if (a === '--group') key('group');
    else if (a === '--title') key('title');
    else if (a === '--text') key('text');
    else if (a === '--image') out.image.push(argv[++i] || '');
    else if (a === '--name') key('name');
    else if (a.startsWith('--')) {
      console.error(`未知参数: ${a}`);
      process.exit(2);
    } else out._.push(a);
  }
  return out;
}

const HELP = `nx-kv-rt — 远程共享任务服务（数据展示 + 快速共享）

用法:
  nx-kv-rt serve   [--port 8910] [--home DIR] [--auth oidc|dev]
                   [--oidc-issuer URL] [--oidc-client-id ID]
  nx-kv-rt status  [--home DIR]
  nx-kv-rt group add <名称> | group list            [--home DIR]
  nx-kv-rt token add <名称> [--name …]              [--home DIR]
  nx-kv-rt entry add --group <id|名称> --title … [--text …] [--image path…]  [--home DIR]

OIDC 配置也可以写进 <home>/config.json（serve 的参数优先）:
  { "auth": "oidc", "oidc": { "issuer": "…", "clientId": "…" } }
`;

function resolveHome(args: Args): string {
  return args.home || rtHomeFromEnv();
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0] || '';
  const home = resolveHome(args);

  if (!cmd || cmd === 'help' || cmd === '--help') {
    console.log(HELP);
    return 0;
  }

  if (cmd === 'status') {
    const store = new RtStore(home);
    const cfg = readConfigFile(home);
    console.log(
      JSON.stringify(
        {
          home,
          groups: store.listGroups().length,
          openEntries: store.listGroups().flatMap((g) => store.listEntries(g.id, 'open')).length,
          auth: cfg.auth || 'dev',
        },
        null,
        2,
      ),
    );
    store.close();
    return 0;
  }
  if (cmd === 'group') {
    const sub = args._[1] || '';
    const store = new RtStore(home);
    if (sub === 'add') {
      const g = store.addGroup(args._[2] || args.title || '');
      console.log(`已建工作空间: #${g.id} ${g.name}`);
    } else if (sub === 'list') {
      for (const g of store.listGroups()) console.log(`  #${g.id}  ${g.name}`);
    } else {
      console.error('用法: nx-kv-rt group add <名称> | group list');
      store.close();
      return 2;
    }
    store.close();
    return 0;
  }

  if (cmd === 'token') {
    const sub = args._[1] || '';
    if (sub !== 'add') {
      console.error('用法: nx-kv-rt token add <名称>');
      return 2;
    }
    const name = args._[2] || args.name || basename(String(process.cwd()));
    const store = new RtStore(home);
    const token = `rtp_${Array.from({ length: 4 }, () => Math.random().toString(16).slice(2, 10)).join('')}`;
    const { sha256Hex } = await import('./store.js');
    const id = store.createToken(name, sha256Hex(token));
    store.close();
    console.log(`接入令牌已创建（#​${id} ${name}），只显示这一次:`);
    console.log(token);
    return 0;
  }

  if (cmd === 'entry') {
    const sub = args._[1] || '';
    if (sub !== 'add') {
      console.error('用法: nx-kv-rt entry add --group <id|名称> --title <标题> [--text 正文] [--image path…]');
      return 2;
    }
    const store = new RtStore(home);
    const groupRef = args.group;
    const group = /^\d+$/.test(groupRef)
      ? store.groupOf(Number(groupRef))
      : store.listGroups().find((g) => g.name === groupRef) || null;
    if (!group) {
      console.error(`找不到工作空间「${groupRef}」（先 group list 看看）`);
      store.close();
      return 2;
    }
    const title = args.title;
    if (!title) {
      console.error('缺少 --title');
      store.close();
      return 2;
    }
    const entry = store.addEntry({ groupId: group.id, title, text: args.text, createdBy: 'cli' });
    for (const image of args.image.filter(Boolean)) {
      try {
        const raw = readFileSync(image);
        const ext = basename(image).match(/\.(png|jpe?g|gif|webp|svg|bmp)$/i)?.[0] || '.png';
        const id = store.addImageMeta(0, basename(image), 'image/' + ext.replace('.', ''), raw.length, ext);
        writeFileSync(store.imageFilePath(id, ext), raw);
        store.attachImage(id, entry.id);
      } catch (e) {
        console.error(`图片 ${image} 读取失败: ${(e as Error).message}`);
      }
    }
    console.log(`已共享到「${group.name}」: #${entry.id} ${entry.title}`);
    store.close();
    return 0;
  }

  if (cmd === 'serve') {
    const fileCfg = readConfigFile(home);
    const authMode = (args.auth || String(fileCfg.auth || 'dev')) === 'oidc' ? 'oidc' : 'dev';
    const oidcIssuer = args.oidcIssuer || String((fileCfg as any).oidc?.issuer || '');
    const oidcClientId = args.oidcClientId || String((fileCfg as any).oidc?.clientId || '');
    const server = new RtServer({
      port: args.port || Number(fileCfg.port) || 8910,
      home,
      authMode,
      oidc: oidcIssuer && oidcClientId ? { issuer: oidcIssuer, clientId: oidcClientId } : undefined,
    });
    const port = await server.start();
    const real = server.oidcConfig;
    console.log(`nx-kv-rt serve`);
    console.log(`  http://localhost:${port}/`);
    console.log(`  home : ${home}`);
    console.log(`  auth : ${real ? `oidc（${real.issuer}）` : 'dev 本地登录（未配置 OIDC，仅限本机调试）'}`);
    if (real && args.oidcIssuer && args.oidcClientId) {
      writeConfigFile(home, { auth: 'oidc', oidc: { issuer: args.oidcIssuer, clientId: args.oidcClientId } });
    }
    return 0;
  }

  console.error(`未知命令: ${cmd}\n${HELP}`);
  return 2;
}

main()
  .then((code) => {
    if (code !== 0) process.exitCode = code;
  })
  .catch((e) => {
    console.error(`nx-kv-rt: ${(e as Error)?.message || e}`);
    process.exitCode = 1;
  });
