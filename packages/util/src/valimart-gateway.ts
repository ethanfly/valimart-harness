// 构建时将公司 CA 公共证书和它唯一对应的源一起写入，运行时切换网关不能转移信任。
declare const VALIMART_BUILD_ORIGIN: string
declare const VALIMART_BUILD_CA: string

export const embeddedOrigin = typeof VALIMART_BUILD_ORIGIN === "string" ? VALIMART_BUILD_ORIGIN : ""
const certificate = typeof VALIMART_BUILD_CA === "string" ? VALIMART_BUILD_CA : ""

export function gatewayTls(url: string, origin = embeddedOrigin, ca = certificate) {
  if (!ca || !origin || !url.startsWith("https://")) return
  const target = URL.parse(url)
  if (!target || target.origin !== origin || target.username || target.password) return
  return { ca }
}
