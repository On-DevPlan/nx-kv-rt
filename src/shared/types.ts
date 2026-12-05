// 远程数据形状：devctr KV（todo:open / todo:done + 组 + 图床）到插件 UI 的映射类型。
// 只放形状，不放实现。

/** 工作空间（= devctr 组，id 由 devctr 分配）。 */
export interface RtGroup {
  id: number;
  name: string;
  createdAt: string;
  /** 组内成员数（devctr 下发；>1 即「共享」）。 */
  members?: number;
}

/** 条目里的图片引用（devctr 图床 fileId；下载走 /files/<id>）。 */
export interface RtImage {
  id: string;
  name: string;
  contentType: string;
  size: number;
}

/** 共享任务条目。所有条目都在同一个主题下（topic 固定），靠 group 分工作空间。 */
export interface RtEntry {
  id: number;
  groupId: number;
  /** 固定为共享主题名（数据展示口径统一，v1 不做远程多主题）。 */
  topic: string;
  title: string;
  text: string;
  status: 'open' | 'done';
  createdBy: string;
  createdAt: string;
  doneAt: string;
  /** 领取方回填：被哪个队列领走了。 */
  doneNote: string;
  images: RtImage[];
}

/** /api/whoami：登录态自检（插件「验证连接」也用它）。 */
export interface RtWhoami {
  mode: 'oidc' | 'dev';
  authed: boolean;
  user: string;
  via: 'session' | 'token' | '';
}

/** POST /api/tokens 的一次性返回；之后只显示掩码。 */
export interface RtTokenCreated {
  id: number;
  name: string;
  token: string;
}

export interface RtTokenView {
  id: number;
  name: string;
  masked: string;
  createdAt: string;
  lastUsedAt: string;
}

/** 认证失败的统一形状（HTTP 401）。 */
export interface RtAuthError {
  error: 'unauthorized';
  message: string;
}
