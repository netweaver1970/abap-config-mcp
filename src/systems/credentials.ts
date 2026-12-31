/**
 * SAP passwords in the operating system's own credential store, so connections.json holds none:
 *   macOS    the login Keychain            (security)
 *   Windows  Credential Manager, generic   (advapi32 CredRead/CredWrite through PowerShell)
 *   Linux    Secret Service / GNOME Keyring (secret-tool)
 * Items are service "abap-config-mcp", account "<connection id>/<SAP user>".
 *
 * Secrets go to the helper processes on stdin, never on a command line, and are never logged.
 * promptSecret() asks for one in the OS's own password dialog, so a password typed for a system
 * added from Claude never passes through the chat.
 */
import { spawnSync } from "child_process"
import { existsSync } from "fs"
import { userInfo } from "os"
import { join } from "path"

export const SERVICE = "abap-config-mcp"

export interface SecretStore {
  readonly name: string
  get(account: string): string | undefined
  set(account: string, secret: string): void
  remove(account: string): boolean
}

export const accountFor = (id: string, user: string) => `${id}/${user}`

const run = (cmd: string, args: string[], input?: string) =>
  spawnSync(cmd, args, { input, encoding: "utf8", timeout: 60_000, windowsHide: true })

// ── macOS ────────────────────────────────────────────────────────────────────────────────────────
const q = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
// Always the user's own login keychain, found from the account's real home folder (not $HOME).
// Without this, `security` looks for a keychain under $HOME; when that is another folder, macOS
// shows "A keychain cannot be found… Reset To Defaults", which must never happen.
function loginKeychain(): string {
  const home = userInfo().homedir
  const kc = [join(home, "Library/Keychains/login.keychain-db"), join(home, "Library/Keychains/login.keychain")].find(existsSync)
  if (!kc) throw new Error("No login keychain found for this Mac user. Set the password with SAP_PASSWORD_<ID> instead.")
  return kc
}
const runSecurity = (args: string[], input?: string) =>
  spawnSync("security", args, { input, encoding: "utf8", timeout: 60_000, env: { ...process.env, HOME: userInfo().homedir } })

const macStore: SecretStore = {
  name: "macOS Keychain",
  get(account) {
    const r = runSecurity(["find-generic-password", "-s", SERVICE, "-a", account, "-w", loginKeychain()])
    return r.status === 0 ? r.stdout.replace(/\n$/, "") : undefined
  },
  set(account, secret) {
    // `security -i` reads the command from stdin, so the password is not in the process list.
    const r = runSecurity(["-i"], `add-generic-password -U -s ${q(SERVICE)} -a ${q(account)} -l ${q(`${SERVICE} ${account}`)} -w ${q(secret)} ${q(loginKeychain())}\n`)
    if (r.status !== 0 || /error/i.test(r.stderr)) throw new Error(`Keychain refused the password for ${account}: ${r.stderr.trim()}`)
  },
  remove(account) {
    return runSecurity(["delete-generic-password", "-s", SERVICE, "-a", account, loginKeychain()]).status === 0
  },
}

// ── Windows ──────────────────────────────────────────────────────────────────────────────────────
const WIN_CRED = `
$ErrorActionPreference = 'Stop'
$req = [Console]::In.ReadToEnd() | ConvertFrom-Json
Add-Type -Namespace AbapMcp -Name Cred -MemberDefinition @'
[StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
public struct CREDENTIAL { public int Flags; public int Type; public string TargetName; public string Comment;
  public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten; public int CredentialBlobSize; public IntPtr CredentialBlob;
  public int Persist; public int AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName; }
[DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool CredReadW(string target, int type, int flags, out IntPtr cred);
[DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool CredWriteW(ref CREDENTIAL cred, int flags);
[DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool CredDeleteW(string target, int type, int flags);
[DllImport("advapi32.dll")] public static extern void CredFree(IntPtr cred);
'@
$target = '${SERVICE}:' + $req.account
if ($req.op -eq 'get') {
  $p = [IntPtr]::Zero
  if (-not [AbapMcp.Cred]::CredReadW($target, 1, 0, [ref]$p)) { 'NONE'; exit 0 }
  $c = [Runtime.InteropServices.Marshal]::PtrToStructure($p, [type][AbapMcp.Cred+CREDENTIAL])
  $s = [Runtime.InteropServices.Marshal]::PtrToStringUni($c.CredentialBlob, $c.CredentialBlobSize / 2)
  [AbapMcp.Cred]::CredFree($p)
  'OK ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($s)); exit 0
}
if ($req.op -eq 'set') {
  $s = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($req.secret))
  $c = New-Object AbapMcp.Cred+CREDENTIAL
  $c.Type = 1; $c.Persist = 2; $c.TargetName = $target; $c.UserName = $req.account
  $c.CredentialBlob = [Runtime.InteropServices.Marshal]::StringToCoTaskMemUni($s); $c.CredentialBlobSize = $s.Length * 2
  $ok = [AbapMcp.Cred]::CredWriteW([ref]$c, 0)
  [Runtime.InteropServices.Marshal]::ZeroFreeCoTaskMemUnicode($c.CredentialBlob)
  if ($ok) { 'OK' } else { 'FAIL ' + [Runtime.InteropServices.Marshal]::GetLastWin32Error() }; exit 0
}
if ($req.op -eq 'remove') { if ([AbapMcp.Cred]::CredDeleteW($target, 1, 0)) { 'OK' } else { 'NONE' }; exit 0 }
`
const psEncoded = (script: string) => Buffer.from(script, "utf16le").toString("base64")
function winCall(req: Record<string, string>): string {
  const r = run("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", psEncoded(WIN_CRED)], JSON.stringify(req))
  if (r.status !== 0) throw new Error(`Windows Credential Manager: ${r.stderr.trim() || `exit ${r.status}`}`)
  return r.stdout.trim()
}
const winStore: SecretStore = {
  name: "Windows Credential Manager",
  get(account) {
    const out = winCall({ op: "get", account })
    return out.startsWith("OK ") ? Buffer.from(out.slice(3), "base64").toString("utf8") : undefined
  },
  set(account, secret) {
    const out = winCall({ op: "set", account, secret: Buffer.from(secret, "utf8").toString("base64") })
    if (out === "FAIL 1312") throw new Error(`Windows Credential Manager is not available in this logon session (error 1312, e.g. over SSH). ` +
      `Run the command in the desktop session (or over RDP), or set the password in the environment the server starts from: SAP_PASSWORD_${account.split("/")[0].toUpperCase()}`)
    if (out !== "OK") throw new Error(`Windows Credential Manager refused the password for ${account} (${out})`)
  },
  remove(account) { return winCall({ op: "remove", account }) === "OK" },
}

// ── Linux ────────────────────────────────────────────────────────────────────────────────────────
const linuxStore: SecretStore = {
  name: "Secret Service (secret-tool)",
  get(account) {
    const r = run("secret-tool", ["lookup", "service", SERVICE, "account", account])
    return r.status === 0 && r.stdout ? r.stdout.replace(/\n$/, "") : undefined
  },
  set(account, secret) {
    const r = run("secret-tool", ["store", "--label", `${SERVICE} ${account}`, "service", SERVICE, "account", account], secret)
    if (r.status !== 0) throw new Error(`secret-tool refused the password for ${account}: ${r.stderr.trim() || r.error?.message}`)
  },
  remove(account) { return run("secret-tool", ["clear", "service", SERVICE, "account", account]).status === 0 },
}

let override: SecretStore | null | undefined
/** Tests: a store of their own (or null for "no OS store"). */
export function setSecretStoreForTests(s: SecretStore | null | undefined): void { override = s }

/** The OS credential store, or undefined where there is none (Linux without secret-tool). */
export function osStore(): SecretStore | undefined {
  if (override !== undefined) return override ?? undefined
  if (process.platform === "darwin") return macStore
  if (process.platform === "win32") return winStore
  if (process.platform === "linux") return run("secret-tool", ["--version"]).error ? undefined : linuxStore
  return undefined
}

// ── the OS's own password dialog ─────────────────────────────────────────────────────────────────
let promptOverride: ((message: string, user: string) => string | undefined) | undefined
export function setPromptForTests(p: typeof promptOverride): void { promptOverride = p }

/**
 * Ask for a password in a native dialog. Returns undefined when the user cancels or there is no
 * dialog to show (no desktop session); the caller then says how to set it from a terminal.
 */
export function promptSecret(message: string, user: string): string | undefined {
  if (promptOverride) return promptOverride(message, user)
  if (process.platform === "darwin") {
    const r = run("osascript", ["-e", "on run argv", "-e",
      'text returned of (display dialog (item 1 of argv) default answer "" with hidden answer with title "abap-config" buttons {"Cancel", "OK"} default button "OK" with icon note)',
      "-e", "end run", message])
    return r.status === 0 ? r.stdout.replace(/\n$/, "") : undefined
  }
  if (process.platform === "win32") {
    const ps = `$c = Get-Credential -UserName $env:ABAP_PROMPT_USER -Message $env:ABAP_PROMPT_MSG
if ($c) { [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($c.GetNetworkCredential().Password)) }`
    const r = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-EncodedCommand", psEncoded(ps)],
      { encoding: "utf8", timeout: 300_000, env: { ...process.env, ABAP_PROMPT_USER: user, ABAP_PROMPT_MSG: message } })
    const out = r.stdout?.trim()
    return r.status === 0 && out ? Buffer.from(out, "base64").toString("utf8") : undefined
  }
  for (const [cmd, args] of [["zenity", ["--password", "--title", message]], ["kdialog", ["--password", message]]] as const) {
    const r = run(cmd, [...args])
    if (!r.error) return r.status === 0 ? r.stdout.replace(/\n$/, "") : undefined
  }
  return undefined
}
