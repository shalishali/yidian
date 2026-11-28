# 后端回归测试

从仓库根目录运行：

```sh
pnpm --filter server test
```

命令先编译 `server/src`，再运行 `server/test/*.test.cjs`。测试只使用内存 mock，不连接生产服务。
