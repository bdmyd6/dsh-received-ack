# dshmarket 收录申请

插件已发布到 npm（`dsh-received-ack@0.2.1`），代码在 GitHub 上。
要让它出现在 dshmarket 的搜索结果里，还需要向插件精选列表提交收录申请。

## 第一步：给仓库加 topic（必须）

收录要求仓库带有 `dsh-plugin` 这个 topic。

1. 打开 https://github.com/bdmyd6/dsh-received-ack
2. 在仓库名称右侧找到 **About** 区域，点击齿轮图标。
3. 在 **Topics** 里输入 `dsh-plugin`，回车，然后保存。

## 第二步：提交收录申请

1. 打开 https://github.com/awesome-dsh-plugin/awesome-dsh-plugin
2. 点击右上角 **Fork**，把仓库复制到你自己的账号下。
3. 在你复制后的仓库里，进入 `data/plugins/` 目录，新建一个文件，文件名必须是：

   ```
   bdmyd6__dsh-received-ack.yml
   ```

4. 把本目录下 `bdmyd6__dsh-received-ack.yml` 的内容原样粘贴进去。
5. 提交修改，然后回到原仓库，发起 **Pull Request**。

提交后，自动检查会先运行，通过后由维护者审核，通常一天内生效。

## 收录文件内容

```yaml
url: https://github.com/bdmyd6/dsh-received-ack
name: bdmyd6/dsh-received-ack
category: ui
description:
  en: Adds a Get button and like/dislike buttons to each assistant reply, with five rating levels, combo and flip easter eggs, and notifies the model once without waking it.
  zh: 在每条 AI 回复上加 Get 收到按钮和赞/踩按钮，支持五档评价与连击、来回切换彩蛋，并在不唤醒模型的前提下通知它一次。
icon: https://raw.githubusercontent.com/bdmyd6/dsh-received-ack/main/assets/icon-180.png
```

## 需要注意的几点

- **仓库需要创建满 1 天**。你的仓库是今天创建的，明天再提交可以通过这项检查。
- **不要改动列表里的其他文件**，只新增你自己的那一个文件。
- **文件名必须完全一致**，包括两个下划线，否则自动检查会不通过。
- **描述必须属实**。审核时维护者会对照代码核实描述里的内容。

## 如果审核被打回

维护者会在 PR 里留言说明需要修改的地方。按提示修改同一个文件即可，不需要重新发起 PR。
