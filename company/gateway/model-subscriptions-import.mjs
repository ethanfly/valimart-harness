import { ModelManagementFault } from "../models/management.mjs";

const invalid = () => new ModelManagementFault(400, "请检查 Vertex 服务账号 JSON 文件和地区。");
const tokenEndpoints = new Set([
  "https://oauth2.googleapis.com/token",
  "https://accounts.google.com/o/oauth2/token",
  "https://www.googleapis.com/oauth2/v4/token",
]);
const optionalFields = [
  "private_key_id",
  "client_id",
  "client_email",
  "auth_uri",
  "token_uri",
  "auth_provider_x509_cert_url",
  "client_x509_cert_url",
  "quota_project_id",
  "universe_domain",
];

function serviceAccount(input) {
  const project = input?.project_id;
  if (
    (input?.type !== undefined && input.type !== "service_account") ||
    typeof project !== "string" ||
    typeof input.private_key !== "string"
  )
    throw invalid();
  const projectId = project.trim();
  if (!/^[a-z0-9][a-z0-9._:-]*$/i.test(projectId)) throw invalid();
  if (input.token_uri && !tokenEndpoints.has(input.token_uri)) throw invalid();
  // Google 的通用解析器也接受其他凭据类型。仅复制服务账号字段，避免附加配置切换令牌地址或引用本机文件。
  const account = {
    type: "service_account",
    project_id: projectId,
    private_key: input.private_key,
  };
  for (const field of optionalFields) {
    if (typeof input[field] === "string") account[field] = input[field];
  }
  return account;
}

export async function parseVertexImport(bytes, contentType) {
  let form;
  try {
    form = await new Response(bytes, { headers: { "content-type": contentType } }).formData();
  } catch {
    throw invalid();
  }
  const file = form.get("file");
  const region = form.get("location") ?? "";
  if (typeof region !== "string") throw invalid();
  const location = region.trim().toLowerCase();
  if (
    !(file instanceof File) ||
    !file.size ||
    [...form.keys()].length !== (form.has("location") ? 2 : 1) ||
    location.length > 32 ||
    (location && !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(location))
  )
    throw invalid();
  if (file.size > 16 * 1024)
    throw new ModelManagementFault(413, "Vertex 服务账号文件不能超过 16 KiB。");
  let account;
  try {
    account = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()),
    );
  } catch {
    throw invalid();
  }
  return { account: serviceAccount(account), location };
}
