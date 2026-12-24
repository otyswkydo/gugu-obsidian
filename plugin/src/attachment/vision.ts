// Mac 本机识别文字（Vision）：插件和 .lifesystem/cli.mjs 共用。识别脚本第一次用时编译成程序放进系统临时目录
//   （按脚本内容命名，脚本改了自动重编），之后每张图直接跑，不再每次现编译。Node 模块由调用方传进来。
import swift from "./visionScript";

export interface VisionDeps {
  fs: typeof import("fs");
  os: typeof import("os");
  path: typeof import("path");
  crypto: typeof import("crypto");
  /** 跑命令，失败返回 null */
  exec: (cmd: string, args: string[], timeout?: number) => Promise<string | null>;
}

/** 返回跑识别程序的函数：参数照 visionScript.ts（图片路径，或 --pdf 页数上限 路径），失败返回 null */
export function visionRunner(d: VisionDeps): (args: string[]) => Promise<string | null> {
  let built: Promise<string | null> | undefined;
  const build = async () => {
    const { fs, path } = d;
    const hash = d.crypto.createHash("sha256").update(swift).digest("hex").slice(0, 12);
    const dir = path.join(d.os.tmpdir(), `lifesystem-vision-${hash}`), bin = path.join(dir, "vision_ocr");
    if (fs.existsSync(bin)) return bin;
    const tmp = fs.mkdtempSync(dir + "-");
    try {
      const src = path.join(tmp, "vision_ocr.swift");
      fs.writeFileSync(src, swift, { flag: "wx" });
      if (await d.exec("/usr/bin/xcrun", ["swiftc", "-O", src, "-o", path.join(tmp, "vision_ocr")], 300000) === null) return null;
      fs.rmSync(src);
      try { fs.renameSync(tmp, dir); } catch { /* 同时编好的另一份已经放好了 */ }
      return fs.existsSync(bin) ? bin : null;
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  };
  return async (args) => {
    let bin = await (built ??= build());
    // 编好的程序被系统清理掉了：重编一次
    if (bin && !d.fs.existsSync(bin)) bin = await (built = build());
    if (!bin) { built = undefined; return null; }
    return d.exec(bin, args);
  };
}
