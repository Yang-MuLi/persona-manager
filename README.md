# 用户设定管理器 · Persona Manager

SillyTavern 的用户设定管理扩展。以酒馆原生 Persona 为数据源。点顶部笑脸即可浏览、搜索、切换和编辑自己的身份，也能在用户设定与 AI 角色之间共用一张 PNG。支持简体中文和英语。

[English](#english) · [MIT + NO CLAUDE · MITNC-1.0](LICENSE)

## 安装

### 从 Git 仓库安装和更新

1. 打开酒馆的「扩展程序 → 安装扩展程序」，粘贴本仓库的主页地址。末尾带不带 `.git` 均可。分支留空会使用默认的 `release`，也可以手动填写 `release`。
2. 选择「只给我安装」或「给所有人安装」。请只选一种。核对来源后确认安装，在酒馆顶部点笑脸即可使用。
3. 后续在「管理扩展程序」点本扩展的更新按钮，再刷新页面。固定某一版可填写对应的 `install-vX.Y.Z` 标签，需要跟随更新时选回 `release`。

`main`、`vX.Y.Z`、GitHub 自动生成的 Source code 和带 `-source.zip` 后缀的附件供开发使用，运行前需要编译。安装框需要仓库主页 URL。Releases 页和 ZIP 下载地址用于手动下载。

### 手动安装 ZIP

1. 使用编译好的安装包，解压后保留整个 `persona-manager` 文件夹。无须安装 npm 依赖、部署后端插件或修改酒馆源文件。
2. 仅为当前账号安装时，将文件夹放在该账号的数据目录下。默认单用户路径是 `SillyTavern/data/default-user/extensions/persona-manager/manifest.json`。使用自定义数据根目录时，请将 `data` 替换为实际路径。
3. 需要全局安装时，可改用 `SillyTavern/public/scripts/extensions/third-party/persona-manager/manifest.json`。两个位置选一处。Linux 请保留文件名的大小写。
4. 刷新页面，在扩展列表检查 `Persona Manager · 用户设定管理器`。本版已在 Windows 上用 SillyTavern 1.20.2 和 Edge 验证。需要支持 ES 模块、模块 Worker、createImageBitmap 和 OffscreenCanvas 的现代浏览器。

停用扩展并刷新后，原版用户设定管理恢复。已保存的人设和世界书留在酒馆内。收藏随账号保存。语言、卡册视图、每页数量和姓名排序保存在当前浏览器，同一站点的账号共用这些显示偏好。

## 使用

- **打开与切换**　点顶部笑脸打开管理器。点卡片查看详情，点双箭头直接切换。勾号表示聊天正在用的人设，描边表示正在编辑的人设。窄屏点返回箭头回到卡册。
- **跟随主题**　在酒馆「用户设置 → 主题颜色」调色，管理器会自动更新。背景、正文、边框和字体沿用酒馆设置，按钮和选中框取色自引号，使用中的勾号取色自下划线。禁用模糊时，半透明面板会加一层同色衬底，减少聊天文字透印。自定义 CSS 改动酒馆的主题变量同样有效。只针对某个原版面板编写的样式需要另加选择器。
- **管理**　搜索姓名、称号、标签、创作者注释和描述，可按姓名排序、分页、收藏或切换列表与网格。同名卡片会显示编号和称号，没有称号时优先显示绑定的书名，其次显示标签。卡册和备份警告沿用同一套编号，编号不写进人设。窄屏下带着未保存的草稿返回列表，点「继续编辑草稿」就能回来，即使搜索结果为空也能继续编辑。草稿在当前管理窗口内保留。新建时可选「存为新人设」或「保存并使用」。卡册删空后，新建第一张人设时若切过聊天，请查看使用中标记，必要时点「切换身份」。
- **编辑与还原**　展开编辑里按 Esc 或点右上角的 ×，如有未应用的文字会先询问。点「取消」直接退出展开框，点「应用」把文字带回主草稿。撤销全部改动后可直接导出。保存已有卡片时保留搜索、收藏和标签筛选，改名后会跟到卡片所在页。卡片不再符合条件时，详情里会说明原因。
- **单人设操作**　姓名右边的「…」提供复制、删除和关联信息。使用中的人设还可更换头像、同步历史用户消息的名字和头像、设置默认人设、绑定角色或群组及锁定聊天。「同步聊天姓名」在进入聊天后才可用。酒馆自身的绑定规则继续生效。 若原版恢复后同一对象出现多条独占关联，菜单会提示冲突。请核对后手动选择保留哪条。
- **同名聊天**　快速切换时，旧聊天迟到的头像列表不会打断当前核对。切到只有开场白的聊天又立即返回时，管理器会在开场白刷新结束后重新核对最后停留的聊天。发言前请等切换完成，点顶部笑脸查看「使用中」的人设。如果酒馆因聊天同名而跳过了多个人设的选择框，管理器会提醒一次。选人时若离开原聊天，旧答复会失效。若原候选不包含新身份，酒馆仍可能使用默认人设。
- **聊天与保存**　切换聊天后，请等当前人设载入再同步。同步会改写本聊天中所有用户消息的姓名和头像。在确认框里核对姓名和头像文件名后再继续。酒馆通知聊天切换后，管理器会暂停同步，直到原生人设加载完成。若「保存并使用」期间切换了聊天，资料仍可保存，管理器会停止切换身份。若切换前姓名、描述、世界书或注入设置在别处有改动，管理器会保留独立的编辑，显示最新资料供核对。核对后可再点「切换身份」。复制中断后，请留在同一张副本上重试。若提示已保留头像草稿，点「保存」即可补传。若仍提示头像未确认，请在副本上补齐头像后再使用。
- **同时编辑**　打开卡册时，使用中标记会跟随酒馆的身份切换，正在编辑的草稿留在原卡。改名和修改其他原生字段可能分步生效。遇到冲突请先复制草稿，再重新打开卡册核对。改名后如果刷新中断，请核对姓名再重试。原版恢复期间，只有姓名、还没有描述记录的卡会暂缓收藏和关联旧资料。旧资料仍可预览。请等恢复完成后再操作。看到「卡册已更新」时，先核对更新后的卡片，再点一次。若旧备份确实只有姓名，可先编辑并保存这张卡，补齐原版默认字段。
- **全局工具**　右上角的滑杆按钮提供使用统计、PNG 批量备份、原版恢复、图片建卡、切换通知、多重关联、自动锁定与原版面板。Shift 点击顶部笑脸可以直接打开原版，其他扩展加在原版面板上的控件也可在这里使用。
- **大卡册与大文件**　输入法选词结束后再搜索。在酒馆自带的 Fuse 7.1.0 下，完成全卡册的普通短词搜索后，按姓名排序或缩小筛选范围可以复用匹配结果。改词或刷新卡册后会重新匹配。大分页会随滚动加载更多卡片。读取较慢时点「取消读取」或按 Esc，当前草稿会保留。保存和写入操作开始后，请等酒馆返回结果。
- **语言**　点右上角的地球图标，选择「跟随酒馆语言」「简体中文」或 English。支持方向键和回车，Esc 收起菜单。想加其他语言可看[语言包](#语言包)。
- **注入设置**　可编辑提示位置、深度和消息角色。字数在本地显示，按「计算 Token」调用酒馆配置的分词器。分词器可能使用外部服务。

## 创作者注释与标签

- **称号**仍是酒馆原生的短备注。**创作者注释**单独折叠，点开即可阅读或编辑。注释按纯文本显示，保留换行和占位符，不会并入用户的人设描述。切换性格合并与视角时也不会改写注释或标签。
- 点「添加标签」或当前标签，选用卡册已有标签，也能输入新标签。按回车或点「添加」，多个名称可用中英文逗号分隔。点已选项的 × 可移除。单个匹配的搜索词会随之清空。批量输入时只去掉同名项，点「应用」会把剩下的项一起加到草稿中。保存人设后生效。
- 点搜索栏旁的标签图标，选择一个或多个标签后点「应用」。只显示同时拥有这些标签的人设。「系统筛选」下的「未添加任何标签」只找没有标签的人设。自己创建的「无标签」仍在「卡册标签」下。标签筛选可叠加搜索和收藏，点筛选条的 × 可清除标签条件。
- 角色卡内的标签自动带入。「从角色列表提取」还会把该角色在酒馆的本地标签列为候选，点选才加入人设。管理器按人设头像 ID 将注释与标签单独保存在账号扩展设置中，不修改酒馆原有的角色标签或文件夹。
- 原版恢复可能重用任何头像文件名。对带收藏、注释、标签或立绘的人设，管理器在原生描述记录和本账号扩展设置里各放一个相同的随机标记。改名不影响标记，原版 JSON 会带上它，PNG 不会。停用期间删除后再恢复自己的原版备份，若同一 ID 的标记吻合，留在本账号的资料会重新关联。扩展启用时主动删除人设会照常解除关联，原版 JSON 本身不含这些资料。
- **核对恢复内容**　原版 JSON 按头像文件名分开合并姓名和正文。请一次完成一份恢复。恢复期间不要另存原版备份或切换身份。若发现姓名与描述来源可能不一致，管理器会先隔离旧资料，暂停该卡的复制和导出，批量备份会列出跳过的卡。请对照原件核实头像、姓名、正文、称号和世界书，必要时先改好并保存，再点「核对恢复内容」。确认不会自动取回旧注释、标签或立绘。管理器无法从已经混合且没有冲突证据的旧备份推断原始归属。
- **核对旧资料**　标记不符、原人设已缺失，或旧版出厂头像 `user-default.png` 的资料还没有标记时，管理器会把旧资料单独留在账号设置中。分享、复制和 ZIP 都会跳过这份资料。可在同名头像的人设详情里点「核对旧资料」，或选好一张已保存的人设，打开「管理与设置 → 核对旧资料」。看清旧头像文件名、注释、标签和立绘，确认后点「关联到此人设」。为避免覆盖，接收的人设需没有注释、标签和立绘。拿不准时可直接关闭，之后还能查看。关联只恢复立绘和取景信息，不会替换聊天头像。
- 旧版普通头像的两边都没有标记时，原有资料仍按头像 ID 关联，随下一次正常保存设置启用标记。无法据此追溯首次保存前已发生的 ID 复用，也无法区分携带相同标记的改写备份。原版把姓名和描述分开合并，两份备份若用同一头像文件名代表不同人，可能留下前一人的姓名和后一人的描述。遇到这种情况，管理器在原版恢复入口检测到标记与姓名矛盾时，会保留旧扩展资料供手动核对。请避免混合恢复，分享前核对图文。原版恢复文件超过 6 MiB 时，管理器不另读一份大文件。缺少描述、等待找回的带标记资料会留在「核对旧资料」中。这不影响酒馆读取原版备份。
- 单张导出和「添加到角色列表」默认带上已有的注释和标签，分享前可分别取消勾选。转成角色后，酒馆及其扩展会按角色卡规则处理这些字段。原版 JSON 恢复流程保持原样。

## 备份与恢复

1. 点「管理与设置 → 备份 PNG（ZIP）」。全部已保存人设打成一个 ZIP，每人一张标准 V2 PNG，同名文件自动编号。分页、搜索和收藏筛选不影响范围。想把草稿也带走，请先保存。
2. 每张卡包含人设正文、称号、创作者注释、标签、注入设置和绑定世界书的可移植内容。有手选立绘时保留完整画面与取景坐标，其他人设使用已存头像。聊天记录、角色关联、本机路径和收藏状态留在酒馆。分享前请留意卡里附带的注释、标签和世界书。
3. 解压后，从「导入角色卡」选择需要的 PNG。手动选过的头像会按原取景自动重建。需要世界书时勾选「导入并绑定」，再保存人设。「恢复」仍读取酒馆原版 JSON，原版面板也保留了 JSON 备份入口。

打包期间可取消。若世界书或立绘读取超时，会在单卡时限内尝试保留可用内容。原图加书过大时，先尝试附书的封面或头像。若都不可用，会尝试不附书的原图。遇到缺图、缺书或无法导出的卡片时，清单会列出备份序号、姓名、同名编号、称号和关联书名。已打包的卡还会列出实际 PNG 文件名。待核对的注释、标签和立绘按旧头像文件名单列。选「下载可用 PNG」才会下载文件名带 `-partial` 的部分备份。ZIP 使用标准的存储模式，最多 65,535 张，整个包需小于 4 GiB。

打包时若检测到相关人设或世界书变动，会中止并提示重试。对实际用作卡图的头像，插件在读取时记下服务器返回的版本标记或修改时间，打包结束前只复查响应头，最多同时查 4 张。检测到同名头像被替换或删除时，刷新页面后重新备份即可。使用独立立绘或完整预览图的卡片无需复查聊天头像。

复查只在备份时进行。服务器不提供可比较的版本信息或不支持 HEAD 请求时，仍会检查当前页面的变动。酒馆没有整批快照，读取前、复查后或版本标记未变的替换可能无法识别。尽量等备份完成后再从其他设备换图。

酒馆里的某条人设字段损坏或附注超限时，单卡导出会提醒检查这条人设，批量备份也会列出跳过的项。保存后若酒馆仍返回旧头像，请保留草稿，确认页面提示后再重试。

## 全身立绘和聊天头像

- **自己选图**　点「换头像」，或在「管理与设置」里选「用图片新建」。选择 PNG、JPEG 或 WebP 后，点画面定位，拖动方框或四角微调。滑条可调选框大小，也可以用方向键和 + / −，按住 Shift 加速。点「使用头像」只会更新草稿，保存人设后才上传图片。取消取景会留住之前的头像和文字。
- **独立立绘**　只在原版更换聊天头像，不会替换管理器保存的立绘或取景。带立绘的 ZIP 仍用立绘和取景还原小头像。管理器会直接读取本页最近换过的最多 8 个头像，规避旧缩略图。批量刷新或其他设备无通知的改图仍可能需要重新载入。
- **上传中断**　原图已上传但回读与清理都失败时，请保留当前草稿。恢复连接后用同一份草稿重试。只有能核对为本次上传且没有关联记录的图片才会尝试回收。若提示可能有未绑定图片，先保留文件并核对归属。
- **看图和重选**　卡片视图在左侧按比例展示整张图，点放大图标可以查看原始尺寸。右侧和聊天使用方框里的头像。点「重新取景」可从原图修改，保存时复用原件。如果在原版换过头像，可以直接应用原取景。当前头像与选区一致时无需保存，如果不同或暂时读不到，检查预览后再保存。列表视图用小头像。原生头像适配酒馆的 2∶3 缩略图，竖版主题上下的留边只使用选区内的像素。
- **成品卡**　「导入角色卡」、拖放 PNG 及「从角色列表提取」都直接进入设定预览，不要求裁图。已有人设直接显示酒馆留存的头像文件，先前丢失的画面细节无法恢复。只有你主动换图，才会为这条人设另存立绘。
- **图片方向和颜色**　带 EXIF 的 PNG 按浏览器显示方向处理。即使方向本来就正确，也可能重新编码。导入带 ICC 配置或非标准伽马值的卡片时，头像先转换到 sRGB，避免酒馆处理头像后颜色变暗。直接复用 PNG 原始像素的导出和备份会一并保留 ICC 配置。源文件不变。
- **保存位置**　手选原件会按原文件保存到当前酒馆账号的 `user/images/Persona-Manager/`，原图可能带有 EXIF 或其他内嵌信息。最长边超过 1024 像素或超过 3 MiB 时，另存一份适合卡册的等比预览。扩展设置只记图像标识、格式、尺寸和取景位置。复制人设可以共用同一原图，换图或删除人设后不会自动清理已保存的原件。原始文件和所在账号的其他资料仍由酒馆管理。

## 一卡双用

- **角色转人设**　点「导入角色卡」选取 PNG，或点旁边的证件图标「从角色列表提取」。也可把单个 PNG 拖进管理器。预览确认后才会新建人设。不会覆盖原角色或同名人设。
- **字段**　读取头像、姓名、描述、创作者注释和标签，单独的性格字段可合并。只因换行格式不同或对调后相同的段落不会重复添加。兼容旧卡的 `creatorcomment`。整行标签可用中英文逗号或换行分隔。数组中单个标签内的逗号原样保留。跳过场景、开场白、备用开场、对话示例、系统提示、后置指令及第三方插件数据。描述里的文字会原样保留，混写在描述内的剧情仍需手动删改。
- **兼容卡**　声明为 V2 或 V3 的卡需包含对象形式的 `data`。内外层姓名不一致时，只读内层的注释和标签，避免导出旧附注。同名兼容卡的内层字段若是 null 且读取了外层资料，预览会提醒核对。遇到 `<BOT>` 或 `<USER>` 会提醒核对视角。酒馆可能会清理角色姓名中的文件名保留字符，下载 PNG 可以保留原名。旧卡经过酒馆角色列表中转时，原生入库可能改写姓名或标签。建议直接导入原始 PNG，分享前核对注释和标签。
- **视角**　默认将 `{{char}}` 与 `{{user}}` 对调，兼容大小写和名称两侧留白，如 `{{ Char }}`。导入时可以关闭。内嵌书的正文和主次关键词跟随这一选择。单独导入的 JSON 视为用户侧内容。导出到角色时执行反向对调。人名、普通代词及其他宏不会自动改写。
- **人设转角色**　先保存，点「导出 PNG」。可下载标准 Character Card V2 文件，也可在支持的酒馆中直接点「添加到角色列表」。生成一张独立角色卡，开场白等角色专属字段留空。注释和标签写入 `data.creator_notes` 与 `data.tags`，用户称号和注入设置由 `data.extensions.personaManager` 保存。聊天记录、关联 ID 和本地路径不写入卡片。后续编辑两份资料互相独立。
- **添加失败时**　若酒馆没有返回确认，先在角色列表查找刚才的卡。只有确认未添加时才重试，以免出现重复角色。
- **兼容范围**　支持常见 V1、V2 与 V3 PNG 的 `tEXt` / `chara` 和 `ccv3` 数据，同时存在时优先 V3。输出使用一个 `chara` 数据块。导入成品卡时，源文件保持不变，酒馆使用的头像副本最长边为 1024 像素。导出默认采用手选立绘的完整画面和原尺寸，没有独立立绘时使用已存头像。大图导出可以选择最长边 1024 像素的完整预览。单张分享导出不写入取景位置或原件路径，也不保留原卡的全部扩展。

## 世界书

1. 在「世界书」选择已有书，选「不绑定世界书」即可解除。当前人设可点书本按钮打开酒馆原生世界书编辑器。
2. 遇到内嵌 `character_book`，先预览条目，确认后勾选「导入并绑定」。单独的酒馆世界书 JSON 或标准角色书 JSON 可用「导入世界书 JSON」选择，或单文件拖放。单独选择文件会预选导入，可在保存前取消。
3. 导入新书时，预览会显示带 `· PM-` 和随机短码的独立书名，降低两台设备同时导入时重名的风险。若直接「添加到角色列表」并附书，角色副本的内嵌书名使用 `· AI-` 短码。普通 PNG 下载和 ZIP 备份保留原书名，手动交给酒馆导入时请核对同名提示。每个人设一次绑定一本书，切换绑定会保留旧书文件。
4. 单张导出默认不附带世界书。勾选后，书的说明、条目名、注释、正文、优先级、关键词及可移植的匹配设置会随 PNG 分享。向量化条目可能使用酒馆已配置的向量服务。本地角色筛选、第三方自动化、触发器列表和未知扩展不会随卡迁移。
5. 同一条目同时带有 `enabled` 和 `disable` 时，任一字段明确关闭即可保持禁用。若同时存在 `keys` 和 `key`，管理器会根据条目编号和位置判断原始格式，优先读取对应的关键词。单个字符串会作为一个完整关键词处理。条目优先级等信息可供导出保留，实际触发顺序由酒馆决定。
6. 导出时以当前条目为准。旧书的原始副本若缺少 `uid`，正文、备忘、关键词、开关、插入顺序或匹配设置出现冲突时，导出会略过只存在旧副本中的名称、优先级和字面匹配标记。移入或复制条目时还会核对实际生效的位置和扫描设置。若两个条目所有可比较的数据完全一样，仍无法区分它们。分享前请核对旧书。现有世界书文件保持原样。
7. 改绑已有书时，保存前会核对服务器目录。目标书已删除时，原绑定和当前草稿都会保留。新导入书的字面匹配条目会在酒馆本地留下关键词校验值，帮助判断后来是否改过正则。该值不会写入分享的 PNG。

外部卡片和世界书都应当作不可信资料。预览只展示文字，插件不会执行卡里的脚本或把描述拼成命令。保存使用后，酒馆仍可能解析宏，模型也可能受正文指令影响。分享或启用前请检查完整内容，尤其是常驻条目及宏。备份恢复只应选择自己的可信备份。

输入限制为单张图 32 MiB、2000 万像素、单边 12288 像素，单格式 PNG 的角色编码数据与导出上限均为 8 MiB。酒馆同时写入 chara 和 ccv3 时，仅读取 ccv3，最多 12 MiB，给重复的兼容字段留出余量。独立 JSON 最多 6 MiB，单本书最多 5000 条。姓名最多 160 个 UTF-16 码元，称号 300 个，描述与创作者注释各 256000 个。每张卡最多 128 个标签，每个标签最多 100 个 Unicode 码点。正文和注释的显示字数也按码点计算。比如「𠮷野」显示为 2 字，存储占 3 个 UTF-16 码元。导入时过长的注释和不合规的标签会跳过并提示。性格字段过长时，预览会提示并保留可用的描述。若高优先级的 V3 数据损坏，会提示读取失败，以免误用过期的 V2 内容。

酒馆分步保存书与人设。若目录刷新或正文核对失败，保留草稿再点保存即可。取消另一本书的预览后，仍会核对原书并保留写入时的视角。提交绑定前发现书被修改或删除会暂停，不会随草稿一起删除已写入的书。若需更换占位符对调方式，请在写入内嵌书前完成。

扫描深度、黏性、冷却和延迟都支持命令写入的科学计数法，例如 `"1e1"`。酒馆 1.20.2 对黏性和冷却的文本零与数值零有不同的触发节奏。管理器会把文本 `"-0"` 保存为文本 `"0"`，数值 `0` 保持为数值。非零的负时长仍会被过滤。

对原生世界书，以及带字符串关键词数组和标准插入位置（`before_char` 或 `after_char`）的角色书条目，负数递归延迟等级按原值保存，负扫描深度按 `0` 保存，避免继承全局深度。聊天内的负数和小数注入深度会原样保留，酒馆可能不会插入这些条目。旧卡若已缺少这些值，请从原书重新导出。

导出与备份直接读取服务器上已保存的世界书。先等原版编辑器保存完成。勾选导出世界书会载入快照，如果确认期间酒馆通知内容已更新、绑定变化或读取失败，导出会暂停。重新勾选可刷新快照，取消勾选即可仅导出人设。同一份 ZIP 里重读同名世界书时会核对可迁移内容，发现变化便停止打包。

用普通头像导出时，当前页面收到这张人设的更新通知，或检测到原版面板正在上传的头像已更换，会暂停交付。请等换图完成后核对再导出。其他设备静默换图或宿主未提供通知时，本页可能无法感知。回复生成期间请等生成结束再添加到角色列表。

## 语言包

语言菜单只改变插件文字。酒馆原生弹窗仍用酒馆自己的语言。升级时沿用旧版中英文选择，首次安装默认跟随酒馆。新选择只保存在当前浏览器的同一站点（协议、主机、端口），同站点的多个账号共用，不会跨设备同步。浏览器禁用站点存储时，本页仍能切换。

### 添加翻译

1. 在插件目录的 [locales](locales/) 中复制 [en.json](locales/en.json)，以小写语言代码命名，如 `ja.json` 或 `pt-br.json`。翻译右侧文字，保留左侧键名和 `{{char}}`、`{{user}}` 等占位符。未译条目可以直接省略，界面会补上英文。文件使用 UTF-8 和纯文本，每份不超过 256 KiB。
2. 在 [index.json](locales/index.json) 的数组内添加一项 `{"id":"ja","name":"日本語"}`。代码与文件名逐字一致，菜单按清单顺序显示各语言的自称。保留内置的 `en` 和 `zh-cn`。一个最小可用的 `ja.json` 可以只写 `{"language":"表示言語","name":"名前"}`。
3. 直接编辑已安装的副本时，保存后刷新酒馆，点地球图标选取新语言。无需改 TypeScript、重编插件或重启酒馆。通过 Git 安装时建议在自己的分支维护翻译，直接修改安装目录可能与后续更新冲突。
4. 准备贡献时只需提交新 JSON 和清单改动。在源码根目录可用 Python 3.10+ 执行 `python -B tools/package.py --check-locales`，检查重复键、漏译数量、文件名与占位符，无需安装 Node 依赖。两份发布包只收录清单中登记的语言文件。

若切换失败，界面保留原语言。检查文件大小写、逗号和引号。若酒馆在保存人设或收藏时提示「设置无法保存」，先复制未保存的文字，再刷新页面。多套独立酒馆即使端口不同，也可能共用同一主机名下的会话 Cookie。可用不同主机名或独立浏览器配置文件隔离会话。

**保存与重试**　酒馆可能先提示人设已创建，稍后才写入账号设置。保存、复制或删除时请等管理器核实。本页会把一个不含人设内容的短标记放在账号存储的 `persona-manager.save`，收到对应通知后再从酒馆读回设置核对。正常保存读一次，若读取中遇到其他保存通知，最多复查一次。若另一次切换在前一次回执之前发生，也会核对。未核实时请留在本页，检查连接和酒馆的写入权限，在同一张卡上重试。

**删除人设**　同时修改姓名和正文后，酒馆可能仍在刷新头像列表。这时管理器会暂缓删除，等列表刷新结束后再试。确认删除后，酒馆先移除头像，随后才写入设置。请等卡册更新再刷新网页。若提示未确认，点「重试保存」只会重试设置写入，不会再次删除头像。取消重试无法撤销已经完成的删除。

如果上一笔请求晚到，管理器会先核对服务器和当前页。只有能对应到本页前一笔请求、确实发生回退时，才会借酒馆自己的保存流程补交一次当前设置。只收到迟来的回执不会触发补写。请避免多端同时编辑同一账号。酒馆按整份写入设置，其他页面仍可能在核验之后覆盖它。

通常等待上限为 10 秒。其间其他账号设置连续变化时，最多多等 10 秒。未提交的草稿可以放弃。已经提交的内容可能随后写入，选择「仍然离开」无法撤销。留在同一页面再打开原卡仍可重试。若其他扩展改了同一字段，请先复制草稿，再核对最新资料。新头像或世界书已写入而设置未确认时，重试会复查这些资源。

**恢复与复制**　原版恢复会先登记姓名，再补入正文等资料。超过 6 MiB 的原版备份仍由酒馆处理，插件不会再解析整份文件，无法确认的旧资料留待手动核对。如果恢复中断且文件选择一直被拦，请先另存草稿，确认没有恢复任务仍在进行后刷新页面，再选完整原件。请等恢复完成后再切换或编辑尚未补齐的卡。原版复制期间，副本上已编辑的注释、标签、独立立绘和收藏会保留。

删除当前人设后，如果原版还在用旧资料，管理器会暂缓同步和绑定。即使新卡沿用了原头像文件名，也请点「切换身份」重新应用人设，再核对同步框里的姓名。多设备编辑时请先刷新旧页面再修改资料，避免旧设置覆盖新内容。

## 开发与资源使用

在源码目录按下方 [Development](#development) 的命令构建。日常开发保留可读的 TypeScript 编译产物。打包时用锁定版本的 Terser 压缩临时副本，校验模块路径，并对安装版代码重跑测试。安装版无额外运行时依赖。

卡册按需加载。64 KiB 以内且两边均不超过 512 像素的小型 PNG 可直接预览。小头像在不带世界书且正文、注释和标签合计不超过 16000 个 UTF-16 码元时也可直接导出。两种路径共用同一套校验。大图、头像转换、长正文及带书导出使用临时 Web Worker，任务结束或取消时释放。

批量备份在后台逐张处理。相邻卡片共用同一份立绘或世界书时，Worker 可分别复用已校验的 PNG 片段和转好人称的世界书。重新读取的同名书会重新处理。每张卡仍各自写入正文、标签和取景信息。浏览器仍需容纳生成的 ZIP。8 MiB 起的 PNG 在支持流式读取的浏览器中分段校验，支持 BYOB 时复用 512 KiB 的读取缓冲区。完整的卡片文本、解码位图与编码结果仍需单独的内存。

## English

**Persona Manager** replaces the smiley entry for native SillyTavern personas. It provides a searchable card gallery, favorites, quick switching, editing, native connections, and portable PNG cards. The extension uses the host's persona and lorebook storage. Tested with SillyTavern 1.20.2 in Edge on Windows.

In **Extensions → Install extension**, paste the repository URL. Leave the branch blank to follow the default `release` branch, or enter `release` explicitly. Update in **Manage extensions** and refresh the page. Use `install-vX.Y.Z` only to pin a particular build. The `main` branch, `vX.Y.Z` tags, GitHub source archives and `-source.zip` files require compilation.

Extract the built `persona-manager` folder into your user's `data/default-user/extensions/` directory, or use `public/scripts/extensions/third-party/` for a global install. Choose one location and preserve filename case. Refresh the page. No server plugin or runtime packages are needed. Use a modern browser with module workers and OffscreenCanvas.

- Open the manager with the top smiley. Click a card to edit it or its arrows to switch. The check mark indicates the active identity. Save changes explicitly. When the gallery is empty, the first new persona becomes active. Language, layout, page size and name order are local to the browser and site. Favorites belong to your account.
- The gallery waits for IME composition to finish and progressively renders large pages. For slow reads, use Cancel loading or Esc to keep the current draft. Let saves finish once writing has started.
- With SillyTavern's bundled Fuse 7.1.0, sorting by name or narrowing the filters can reuse the last full-gallery search for short, plain terms. Changing the query or refreshing the gallery triggers a new search.
- Colors follow SillyTavern's theme variables as they change. Buttons and selections draw from the quote color, and the active check mark uses the underline color. When blur is disabled, a matching tint improves legibility over chat text. Custom CSS that targets only a particular native panel may need an additional selector for the manager.
- **Expand editor** asks before discarding unapplied text via Esc or ×. **Cancel** drops the expanded edit and **Apply** brings it back to the draft. Undo every change to re-enable export. Saving an existing card preserves the current search, favorites and tag filters. Renaming can move the selected card to another page.
- Choose **Change photo** or **Tools & settings → New from photo** to pick a PNG, JPEG or WebP. Click to position the square, drag it or its corners, or use the slider. Arrow keys move the frame, + and − resize it, and Shift accelerates adjustments. **Use avatar** updates the draft. Save the persona to upload. **Reframe** reuses the artwork. Apply the same frame to restore a portrait changed elsewhere. If the current portrait differs or cannot be checked, review the preview and save.
- The grid shows the complete illustration. **View artwork** opens the original. Chat and the compact list use the selected avatar. Finished PNG cards, dropped PNGs and characters selected from the library go straight to the profile preview. Imported portraits keep the existing 1024 px long-edge limit. Existing personas use the best image the host has kept.
- PNGs with EXIF data follow the browser’s orientation and may be re-encoded even when upright. Imported avatars with ICC profiles or nonstandard gamma are converted to sRGB before upload. Exports and backups that reuse original PNG pixels keep their ICC profile. Source files stay intact.
- Manually selected originals, including any embedded metadata, are stored in the account's `user/images/Persona-Manager/` folder. Images larger than 1024 px on either edge or 3 MiB get a separate cover. Settings store only a reference and framing details. Copies can share the original. Replacing a photo or removing a persona keeps previously saved files.
- Use the menu next to the name for duplication, deletion and connections. The active persona supports default, character/group and chat locks, portrait cropping, and syncing existing user messages in an open chat. The sliders menu includes native settings, statistics, PNG backup and native restore. Shift-click the smiley for the original panel. Disable and refresh to restore the original entry. If a native restore creates conflicting exclusive links, the menu flags them for manual review.
- Wait for the active persona to load before syncing. Review the name before confirming the change to all user message names and avatars in this chat. If the chat changes during Save and use, the profile can still be saved, and the switch is cancelled. If copying is interrupted, retry on the selected copy. Save again to upload a retained avatar draft. If the avatar still cannot be verified, set it on the copy before using it.
- **Tools & settings → Back up PNGs (ZIP)** downloads every saved persona as a separate V2 PNG in one ZIP. Filters and pages have no effect. Save drafts first. Duplicate filenames receive numbers. Each card includes the saved portrait or full artwork, any manual framing, notes, tags and portable entries from its linked lorebook. Check the included lore before sharing. Chats, local connections, paths and favorites stay in SillyTavern.
- Extract the ZIP, then use **Import card** on the PNG you need. The manager recreates the avatar if the card includes a saved frame. Select **Import and link** to keep its embedded lorebook. **Restore** still reads native JSON backups, which can also be created from the original panel.
- Backup warnings use the same duplicate numbers as the gallery, with the title and lorebook name when available. If the page detects a relevant change during backup, it stops and asks you to retry.
- When an avatar supplies the card image, the backup records its ETag or modification time and rechecks the headers before finishing, with up to four HEAD requests in flight. If another device replaces or removes a checked avatar, refresh and retry. Cards that use separate artwork or its full preview skip the avatar check.
- These requests run only during backup. If the server lacks comparable headers or HEAD support, local change detection still works. Changes before the first read, after the check or with identical version information can go undetected. Wait for backup to finish before changing images elsewhere.
- You can cancel while packing. Missing data is listed before you choose whether to download a partial archive marked `-partial`. A single worker processes cards in order. Adjacent cards sharing artwork or a lorebook can reuse verified PNG segments or the converted book. A fresh copy of a book is processed again even if its name matches. Each card keeps its own description, tags and crop. The browser must be able to hold the resulting ZIP, which uses stored PNG entries and supports up to 65,535 files and less than 4 GiB in total.
- Import a PNG, select a character from the existing list, or drop one file into the manager. V1/V2/V3 PNG `chara` and `ccv3` text chunks are supported. The importer reads the name, portrait, description, optional personality, creator's notes and tags. It skips greetings, scenario, examples, system instructions and third-party payloads. Review text already embedded in the description. The optional `{{user}}` and `{{char}}` swap accepts mixed case and surrounding spaces. It applies to descriptions, personality, embedded lorebook text and both keyword lists. Export reverses it.
- Cards marked V2 or V3 require a valid data object. Conflicting names prevent fallback to older notes and tags. The host may rewrite names or tags during character import. For older cards, prefer the original PNG and review these fields before sharing. Check legacy `<BOT>` and `<USER>` references when swapping perspective. The host may change names containing reserved filename characters. A downloaded PNG keeps the original name.
- Expand **Creator's notes** to read or edit plain text separately from the native title and the persona description. Notes and tags are kept in the account's extension settings by avatar ID. Neither field is appended to the persona prompt or affected by placeholder swapping.
- Native restore can reuse any avatar filename. Personas with favorites, notes, tags or artwork get a matching random marker in the native descriptor and account settings. Renaming keeps the marker. Native JSON preserves it and PNG exports omit it. After a deletion while the extension is disabled, restoring your own backup with the same ID and marker can reconnect data still in this account. Deleting a persona with the extension enabled clears the link as usual. Native JSON alone cannot restore the extra data.
- If the host still has the previous persona's details after deletion, select the intended persona again before syncing or locking, even when it uses the same avatar filename. Check the name in the sync dialog.
- A late avatar list from an earlier chat no longer interrupts the current persona check. Switching to another character or group with an identically named chat can prevent the host from offering a choice of linked personas. The manager gives one reminder when this happens. Click the smiley to check the active persona before sending a message.
- Wait for the manager to verify the save or copy. It puts a short random marker in `persona-manager.save` in account storage, waits for the matching event and checks the server copy. A normal save needs one read. If another save completes during that read, the manager checks once more. It also checks overlapping persona switches. If an older request from this page is confirmed to have overwritten the latest one, the manager can resubmit current settings once through SillyTavern. A delayed response alone does not trigger another write. Avoid concurrent edits from other tabs or devices. SillyTavern saves account settings as a whole.
- If the name, description, lorebook or placement changed elsewhere before activation, **Save and use** saves your independent edits and keeps the latest details open for review. Check them before switching.
- If verification fails, keep the page open, check connectivity and server write permissions, and retry on the same persona. The usual wait is up to 10 seconds, with one extra 10-second interval if other account settings keep changing. A retry rechecks new avatars and imported books. You can discard an unsubmitted draft. **Leave anyway** cannot undo a submission that SillyTavern may still save later. You can reopen that persona on this page to retry. If another extension edited the same field, copy your draft before reviewing the changes.
- Restore one native JSON file at a time. SillyTavern handles native backups larger than 6 MiB without a second full parse by the manager. Review unverified extras manually. If an interrupted restore blocks the file picker, make a separate copy of the draft and wait for any active restore to finish before reloading the page and retrying with the original file. If a restored name and description may come from different people, compare the avatar, name, description, title and lorebook with the original backup. Correct and save the details, then use **Review restored persona**. Until then, copy and export are blocked for this entry and ZIP skips it with a notice. Review leaves unlinked data separate. Old backups with no conflicting evidence can still be ambiguous.
- A previous selection expires when you leave the chat. If the new persona was outside the old choices, the host may use your default. Check the active persona and chat lock when warned.
- Changing the native chat avatar alone leaves the independent artwork and crop used by ZIP intact. In this tab, the manager bypasses thumbnails for up to eight recently replaced avatars. If an upload and its cleanup both fail, keep the draft and retry when connected. Only unreferenced files matching that upload can be reclaimed.
- Let native restore finish filling in newly listed personas before switching to or editing them. When a native copy finishes, the copy keeps its own edits to notes, tags, artwork and favorites.
- **Review unlinked data** appears when markers disagree, a persona is missing or the stock `user-default.png` has unmarked legacy data. The old data stays separate in account settings and is excluded from copies, sharing and ZIPs. Open the review from the affected persona, or select a saved persona and choose **Tools & settings → Review unlinked data**. Check the old avatar filename, notes, tags and artwork before choosing **Link to this persona**. To prevent overwrites, the destination must have no notes, tags or artwork. You can close the window and return later. Restoring artwork and framing leaves the chat avatar unchanged.
- Other old records with no marker on either side keep their existing avatar ID links. Protection starts with the next regular settings save. The manager cannot detect earlier ID reuse or distinguish an edited backup carrying the same marker. Native JSON restore merges names and descriptions separately. If two backups use the same avatar ID for different people, the name may come from one backup and the description from the other. Confirm both fields before sharing or relinking. Conflicting extras stay in **Review unlinked data**. For native backups larger than 6 MiB, the manager skips a second read and leaves pending marked data for missing descriptions in review. Native restore still runs. If only the name is available, you can review the old data. Wait for the description record before adding a favorite or linking the data. For a name-only backup, edit and save the persona first. When the gallery refreshes, check the updated card and try again.
- Choose **Add tags** or click the tag row. Pick existing labels or enter comma-separated names, press Enter or **Add**, then **Apply** and save the persona. Click × to remove a label. This clears a matching search term and keeps unrelated pending input. Legacy tag strings accept both English and Chinese commas and line breaks. Commas inside an array element stay in that tag. Local tags on the exact source character are optional suggestions under **From characters**. This never changes the host's character categories.
- Use **Filter by tags** next to search to match all selected labels or choose **System filter → No tags assigned**. A custom tag named **Untagged** works independently. Combine these filters with favorites or search. On single-card export, you can opt out of sharing notes and tags independently. They use the standard `data.creator_notes` and `data.tags` fields and may be read by the character system after import.
- Link one existing lorebook or import a new standalone JSON or embedded book. Review its entries before saving. Imports append a random `· PM-` suffix to reduce naming conflicts across devices. Wait for the native editor to finish saving before export or backup. Both read the server copy. Disconnecting a book leaves its file intact. Automation, local character filters and unrecognized extension settings are omitted. Older books may lack a stable entry ID in their original copy. If entry text, keywords, comments, state, order or matching settings conflict, exports omit names, priorities and literal flags found only in that copy. Check old books before sharing, especially if two entries are identical.
- A new binding to an existing book requires a server directory check. If the book disappeared, the previous binding stays in place. Newly imported literal entries keep a local keyword checksum to detect later edits. This value stays out of shared PNGs.
- Export a saved persona as a V2 PNG, or add it to the native character list. Check the lorebook box to load a snapshot. If the host reports a book update during confirmation or the read fails, export pauses. Clear the box to export only the persona, or check it again to reload the book. The exported character is a separate copy with empty character-only prompt fields. It contains the complete manual artwork when present, otherwise the saved portrait, along with the profile, optional lore, title and placement settings. For large artwork you can choose a smaller copy that retains the entire composition. Single-card exports omit local links, crop coordinates and chats.
- Adding a character directly assigns a separate `· AI-` name to the embedded lorebook. PNG and ZIP downloads keep the original book name. Check for naming conflicts on manual import. If the host did not confirm character creation, check the character list before retrying.
- SillyTavern handles the final settings write. The active marker follows persona changes while the current draft stays on its own card. A rename can succeed before other fields are saved. If a conflict appears, copy your draft before reopening the gallery. For a legacy name-only record, the extension supplies the native blank defaults on write.
- If the book list or the content check fails after a write, keep the draft and save again. Cancelling a second preview preserves the check and perspective for the first book. A change detected before linking pauses the save. Backups also stop if reads of the same book disagree. Partial backups identify affected cards by backup position and the actual PNG filename when available.
- Entry timers and depths retain SillyTavern 1.20.2 behavior. Scan depth, sticky, cooldown and delay accept scientific notation such as `"1e1"` from slash commands. Text `"0"` can behave differently from numeric `0` for sticky and cooldown timers. Negative scan depths in native entries export as `0` to avoid inheriting the global scan depth on import. Negative and fractional in-chat insertion depths are preserved and may prevent insertion. Use the native editor to adjust these values.
- When sharing a regular avatar, an update to that persona on this page pauses delivery. Check the image and try again. Changes on other devices can be silent. Verification checks the server at the time of the save. Refresh stale pages before editing shared data on another device.
- Review all third-party content. Macros and instructions in text can affect future chats. Tokenization and vector retrieval may use your configured services. Only restore trusted backups.
- Small PNG cards up to 64 KiB and 512 × 512 pixels can use an on-demand local parser. Larger images, portrait conversion and exports with lorebooks run in short-lived workers. PNGs of 8 MiB or more use streaming verification where supported. Single-format cards and exports allow 8 MiB of encoded data. When SillyTavern embeds both chara and ccv3, only ccv3 is decoded, with a 12 MiB limit to accommodate duplicated fields. The entire PNG must fit in 32 MiB.
- Duplicate names get numbered labels within the gallery. Names, titles and descriptions are limited to 160, 300 and 256000 UTF-16 code units respectively. Creator's notes allow another 256000 units. Each persona can carry 128 tags of up to 100 Unicode code points each. Displayed character counts also use code points. A supplementary character counts once and takes two UTF-16 units. Oversized optional personality text is skipped with a warning. If a book carries conflicting activation flags, the entry stays disabled. Embedded exports include the book description and entry names.

## Language packs

Use the globe menu to follow SillyTavern or choose a language. Native dialogs keep the host language. A previous language setting is honored until you choose again. New choices are local to this browser and origin, shared by accounts there. With site storage disabled, the selection lasts for this page.

1. Copy [locales/en.json](locales/en.json) to a lowercase file such as `ja.json`. Translate the values as plain text and keep keys and placeholders such as `{{char}}` and `{{user}}`. Missing keys fall back to English. A partial pack can start with `{"language":"表示言語","name":"名前"}`. Use UTF-8 and keep each file within 256 KiB.
2. Append `{"id":"ja","name":"日本語"}` to the array in [locales/index.json](locales/index.json). The ID must match the file stem exactly. Keep both bundled languages. Menu order follows the list.
3. Refresh the page to try the pack in an installed copy. No rebuild is required. For Git installs, keep edits in your own branch to avoid update conflicts.
4. To contribute, send the new JSON and the index change. From the source root, run `python -B tools/package.py --check-locales` with Python 3.10+ to check coverage, filenames, duplicate keys and placeholders. No Node packages are needed for this check. Both archives include registered packs.

## Development

Use the `main` branch or the source ZIP with Node.js 24 and the pinned TypeScript compiler. The browser extension has no runtime npm dependencies. The build writes ES modules to `dist/`.

```
npm ci --include=dev --ignore-scripts
npm run check
python -B tests/package_test.py
python tools/package.py
```

Use `npm run watch` during development. Run `node tests/example.mjs` to create synthetic local fixtures. Packaging uses Python 3.10+ and the project's existing TypeScript compiler. It rebuilds from the exact source list, compacts temporary files with the pinned Terser version, checks module references and reruns the tests on the installable code. The local development build stays readable. The installer contains the entry point, compiled modules, stylesheet, locale files, README and MITNC-1.0 license. Neither ZIP contains local user data.

For an offline Git rehearsal, pass `--git-dir releases/preview.git` to the packager. It creates a separate local bare repository. Its default branch is `release`, while `main` holds the matching sources. It never pushes or changes the checkout's Git history.

## License

本项目原创部分采用 [MIT + NO CLAUDE 许可协议（MITNC-1.0）](LICENSE)。源码公开，使用和再分发须遵守第 2 节的排除条款。酒馆、第三方依赖和导入的内容各自沿用原许可。

The original work in this repository is available under the [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE). This source-available license includes the exclusions in Section 2. SillyTavern, other extensions, and imported content retain their respective licenses. None of those products or materials is distributed with this package.
