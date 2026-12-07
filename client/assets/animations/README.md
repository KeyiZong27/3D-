# Mixamo 动作文件

把从 [mixamo.com](https://www.mixamo.com) 下载的动作放进这个文件夹，按下表命名，刷新页面即生效。
没有对应文件的状态会继续使用程序生成的姿势，所以可以一个一个地替换。

| 文件名 | 用在 | Mixamo 上可搜索的关键词 |
| --- | --- | --- |
| `idle.fbx` | 待机架势 | fighting idle |
| `walk.fbx` | 移动 | walking |
| `light.fbx` | 近战 | punch / jab / cross |
| `block.fbx` | 格挡 | block |
| `heal.fbx` | 治疗 | praying / kneeling |
| `siphon.fbx` | 吸蓝 | casting spell |
| `ko.fbx` | 倒地 | knocked out / dying |
| `jump.fbx` | 腾空 | jump |
| `crouch.fbx` | 蹲下 | crouch idle |

下载设置：

- 角色选 **X Bot**（动作文件只对「训练素体」这个外观生效，其他外观始终使用程序生成的姿势）
- Format: **FBX Binary (.fbx)**
- Skin: **Without Skin**
- 有 **In Place** 选项的动作请勾选（位移由服务器控制）

`light` 会被拉伸到与一次近战等长（0.5 秒），所以尽量挑出手干脆、时长接近的动作，否则看起来会偏快或偏慢。
