export function validBucketName(name: unknown): name is string {
  return typeof name === "string" && /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(name) &&
    !name.includes("..") && !/^\d+\.\d+\.\d+\.\d+$/.test(name) &&
    !/^(xn--|sthree-|sthree-configurator)/.test(name) && !/(-s3alias|--ol-s3)$/.test(name);
}
