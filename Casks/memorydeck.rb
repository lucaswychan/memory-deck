cask "memorydeck" do
  version "1.0.12"
  sha256 "d9687499906ed940b4440707ccd1e3b10f1ae1e7894cc471d23f35c870aeefaf"

  url "https://github.com/lucaswychan/memory-deck/releases/download/v#{version}/MemoryDeck_#{version}_aarch64.dmg",
      verified: "github.com/lucaswychan/memory-deck/"
  name "MemoryDeck"
  desc "One local Markdown memory bank, knowledge base, and Rust MCP server for all AI agents"
  homepage "https://memorydeck.cloud.run/"

  livecheck do
    url :url
    strategy :github_latest
  end

  depends_on macos: ">= :monterey"
  depends_on arch: :arm64

  app "MemoryDeck.app"
  binary "#{appdir}/MemoryDeck.app/Contents/MacOS/memorydeck-cli", target: "memorydeck"
  binary "#{appdir}/MemoryDeck.app/Contents/MacOS/memorydeck-mcp"

  postflight do
    system_command "/usr/bin/xattr",
                   args: ["-drs", "com.apple.quarantine", "--", "#{appdir}/MemoryDeck.app"],
                   must_succeed: false
    system_command "#{appdir}/MemoryDeck.app/Contents/MacOS/memorydeck-cli",
                   args: ["init", "--quiet"],
                   must_succeed: false
  end

  zap trash: [
    "~/.memorydeck",
    "~/Library/Application Support/dev.memorydeck.desktop",
    "~/Library/Caches/dev.memorydeck.desktop",
    "~/Library/Preferences/dev.memorydeck.desktop.plist",
  ]

  caveats <<~EOS
    MemoryDeck keeps your Markdown memory folder (`~/agent_memory`) untouched on uninstall.

    Quick start:
      1. Open MemoryDeck from Applications (or run `memorydeck auto-sync`)
      2. Every detected agent (Codex, Claude Code, Antigravity, Gemini CLI, Hermes, Cursor, Pi, Zed) wires in 1 click.
      3. Optional local semantic search: `ollama pull nomic-embed-text`
  EOS
end
