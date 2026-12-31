# Thunderbird 振り分け同期

同じ LAN にある親機 1 台から、デスクトップ版 Thunderbird にメールの振り分けルールを配信します。子機は専用アドオンだけで動作します。親機でルールを保存すると、起動中の子機が約 1 分ごとに変更を取得します。

**親機の設定が済んでいる場合は、[最新版の TBFilterSync.xpi](https://github.com/temosy/thunderbird-filter-sync/releases/latest/download/TBFilterSync.xpi) を取得して、下の子機の手順だけを実行してください。** 非公開リポジトリにアクセスできる GitHub アカウントでログインしてください。[リリース一覧](https://github.com/temosy/thunderbird-filter-sync/releases) の Assets からも取得できます。

| 役割 | 必要なもの |
| --- | --- |
| 子機 | Thunderbird 128 以降、TBFilterSync.xpi、親機のペアリングコード |
| 親機 | Thunderbird、Node.js 22 以降、固定した LAN 内 IPv4 アドレス |
| 配布用 XPI の再作成 | 親機の IP が配布版の `192.168.1.10` と異なる場合に Python 3.9 以降 |

macOS の Thunderbird 162 でテストしました。Windows と Linux の手順は実機未検証です。Android、iOS、iPadOS は対象外です。

## 子機のセットアップ

各端末で親機と同じ IMAP アカウントを開き、移動先フォルダーが表示されることを確認します。見えない場合はアカウントを右クリックして「購読」で選択します。旧版の常駐プログラムを使っていた場合は先に「旧版からの移行」を参照してください。

### Windows

1. Edge などで XPI をダウンロードし、「ダウンロード」フォルダーに保存します。展開は不要です。
2. Thunderbird の右上のメニューから「アドオンとテーマ」を開きます。
3. 歯車 →「ファイルからアドオンをインストール」で `TBFilterSync.xpi` を選びます。
4. 下の「ペアリングと確認」に進みます。PowerShell や常駐タスクの設定は不要です。

### macOS

1. XPI を「ダウンロード」に保存します。ブラウザで開こうとする場合はリンク先をファイルとして保存します。
2. Thunderbird の「ツール」→「アドオンとテーマ」を開きます。
3. 歯車 →「ファイルからアドオンをインストール」で `~/Downloads/TBFilterSync.xpi` を選びます。
4. 下の「ペアリングと確認」に進みます。ローカルネットワークへのアクセス確認が出たら、Thunderbird に許可します。

### Linux

1. XPI をホームディレクトリ配下の「ダウンロード」などに保存します。
2. Thunderbird のメニュー →「アドオンとテーマ」→ 歯車 →「ファイルからアドオンをインストール」で XPI を選びます。
3. Snap・Flatpak 版でファイルが見えない場合は、ファイル選択画面からアクセスできる場所へ XPI を移します。
4. 下の「ペアリングと確認」に進みます。子機に systemd の設定は不要です。

### ペアリングと確認

1. アドオンの権限を確認します。Thunderbird 内部のフィルターを更新するため、実験的 API によるフルアクセスを要求します。信頼できる配布元の XPI のみ使用してください。
2. アドオンの設定画面で親機の 32 文字のコードを入力し、「接続して同期」を押します。画面が開かない場合はアドオン一覧から「振り分け同期 for Thunderbird」の設定を開きます。
3. 「同期済み」と件数を確認します。フィルター一覧を開いたままだった場合は一覧を開き直してください。「今すぐ同期」で手動取得もできます。

セットアップ済みの Mac 親機では「ペアリングコードを表示.command」を開くか、ターミナルで次を実行します。

```sh
cat "$HOME/Library/Application Support/TBFilterSync/code"
```

コードはパスワードと同様に扱い、チャットや GitHub に貼り付けないでください。

## 親機を新規に構築する場合

既存の親機では再設定は不要です。親機自身には受信用アドオンをインストールしません。

1. Node.js 22 以降を導入し、このリポジトリを非公開の作業ディレクトリに clone するかソース ZIP を展開します。追加の npm パッケージは不要です。
2. Thunderbird の「ヘルプ」→「トラブルシューティング情報」→「プロファイルフォルダー」から該当プロファイルを開きます。
3. 同じ IMAP アカウント内のフォルダーへ移動する通常のルールを最低 1 件作成し、保存します。`ImapMail` の該当サーバーディレクトリで `msgFilterRules.dat` を確認します。
4. 以下の例の IP、プロファイル名、サーバーディレクトリを環境に合わせて変更します。各コマンドはリポジトリのルートで実行します。`setup.cjs` は移動先からアカウントを判別し、親機専用の `config.json` と `code` を作ります。既存設定は上書きしません。

### macOS の親機

```sh
node setup.cjs 192.168.1.10 "$HOME/Library/Thunderbird/Profiles/PROFILE/ImapMail/imap.example.org/msgFilterRules.dat"
cat code
node publish.cjs
```

ログイン時に自動起動する場合は、手動起動した配信を Ctrl+C で止め、次を実行します。リポジトリを後から移動した場合は登録し直してください。

```sh
mkdir -p "$HOME/Library/LaunchAgents"
plist="$HOME/Library/LaunchAgents/local.tbfilter.addon.plist"
plutil -create xml1 "$plist"
plutil -insert Label -string local.tbfilter.addon "$plist"
plutil -insert ProgramArguments -array "$plist"
plutil -insert ProgramArguments.0 -string "$(command -v node)" "$plist"
plutil -insert ProgramArguments.1 -string "$PWD/publish.cjs" "$plist"
plutil -insert RunAtLoad -bool YES "$plist"
plutil -insert KeepAlive -bool YES "$plist"
launchctl bootstrap "gui/$(id -u)" "$plist"
```

停止には `launchctl bootout "gui/$(id -u)/local.tbfilter.addon"` を使います。次回のログイン時に再開します。

### Windows の親機

PowerShell で次を実行します。設定ディレクトリには本人のみがアクセスできる場所を選んでください。

```powershell
node setup.cjs 192.168.1.10 "$env:APPDATA\Thunderbird\Profiles\PROFILE\ImapMail\imap.example.org\msgFilterRules.dat"
Get-Content .\code
node .\publish.cjs
```

自動起動する場合は Ctrl+C で手動配信を止め、タスク スケジューラで自分のログオン時に実行するタスクを作ります。「プログラム」に `(Get-Command node).Source` の出力、「引数」に `(Resolve-Path .\publish.cjs).Path` の出力を二重引用符で囲んで指定します。長時間実行するため、一定時間後に停止する設定を解除します。

### Linux の親機

```sh
node setup.cjs 192.168.1.10 "$HOME/.thunderbird/PROFILE/ImapMail/imap.example.org/msgFilterRules.dat"
cat code
node publish.cjs
```

Snap・Flatpak 版の保存先は Thunderbird のトラブルシューティング情報で確認します。systemd で自動起動する場合は Ctrl+C で手動配信を止めてから、次を実行します。

```sh
mkdir -p "$HOME/.config/systemd/user"
cat > "$HOME/.config/systemd/user/tbfilter.service" <<UNIT
[Unit]
Description=Thunderbird filter publisher

[Service]
ExecStart="$(command -v node)" "$PWD/publish.cjs"
Restart=on-failure
RestartSec=15

[Install]
WantedBy=default.target
UNIT
systemctl --user daemon-reload
systemctl --user enable --now tbfilter.service
```

停止と自動起動の解除には `systemctl --user disable --now tbfilter.service` を使います。

### IP を変更する場合と XPI のビルド

配布版の接続先は `192.168.1.10:49638` です。別の IP を使う場合は、親機の `config.json` の `host` と同じアドレスで XPI を作り、全子機にインストールします。変更後は親機の配信も再起動します。

```sh
# macOS / Linux
python3 build.py --host 192.168.1.20
```

```powershell
# Windows
py -3 build.py --host 192.168.1.20
```

出力はリポジトリ直下の `TBFilterSync.xpi` です。引数を省略すると配布版と同じ接続先になります。ビルドには addon 内の 6 ファイルだけを使用します。

## 同期の挙動と制限

- 編集は親機で行います。親機停止中も子機に反映済みのルールは動作します。同期後の新着が対象です。過去メールに対して自動実行しません。
- 1 つの IMAP アカウントで「フォルダーへ移動」単独の通常ルールを扱います。差出人、件名、宛先、CC、宛先または CC の基本的な文字列条件に対応します。複雑な条件や未購読の移動先がある場合は一括反映を保留します。
- 子機独自のルールは先に実行されます。同名・同内容のルールは同期対象として引き継ぎ、同名で内容が違う場合は停止します。親機で削除したルールや、転送など配信対象外の操作に変えたルールは、子機の同期対象からも取り除きます。
- 既存のルールファイルは変更前にプロファイル内の `TBFilterBackups` にコピーされます。復元するにはアドオンを無効化し、Thunderbird を終了してから現在のファイルを退避し、希望時点のバックアップを元の `msgFilterRules.dat` に戻します。バックアップは自動削除されません。
- 親機の TCP 49638 への接続は、同じ IPv4 の先頭 3 組（/24）に制限しています。ファイアウォールでも信頼できる LAN のみに限定し、ルーターで外部公開しないでください。接続できないときは親機の起動状態、IP、ファイアウォール、コードを確認します。
- HTTP 上で要求を HMAC-SHA-256 で認証し、応答を AES-256-GCM で暗号化します。メール本文やメールパスワードは送りません。ルール内の文字列や移動先には個人情報が含まれる場合があります。コードは子機のアドオンのローカル領域に保存されます。

## 旧版からの移行

旧版の TBFilterReceiver を導入した子機だけ、二重実行防止のため自動起動を解除してから OS に再ログインします。既存のルールとバックアップは残せます。Thunderbird MCP は別用途で使っていれば残せます。

- Windows（コマンドプロンプト）　`reg delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v TBFilterReceiver /f`
- macOS　`launchctl bootout "gui/$(id -u)/local.tbfilter.receiver"` を実行し、`~/Library/LaunchAgents/local.tbfilter.receiver.plist` を LaunchAgents の外に移します。
- Linux　`~/.config/autostart/tbfilter-receiver.desktop` を autostart の外に移します。
