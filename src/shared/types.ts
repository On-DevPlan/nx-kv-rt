// nx-kv-rt 的 HTTP 契约类型：远程服务（src/rt）与插件两半（src/plugin）共用。
// 只放形状，不放实现——rt 面板是 vanilla JS 不 import 这里，改动时两处一起对。

/** 工作空间（与 nx-kv 的 group 无强制对应，id 由远程服务分配）。 */
export interface RtGroup {
  id: number;
  name: string;
  createdAt: string;
}

/** 条目里的图片引用（正文外挂；下载走 /images/<id>）。 */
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
