param(
  [Parameter(Mandatory=$true)][string]$TextFile,
  [Parameter(Mandatory=$true)][string]$Out,
  [string]$Voice = '',
  [int]$Rate = 0
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech

# Text is passed via a UTF-8 file so this script stays pure ASCII
# (Windows PowerShell 5.1 reads BOM-less UTF-8 scripts as ANSI and garbles CJK).
$text = [System.IO.File]::ReadAllText($TextFile, [System.Text.Encoding]::UTF8)
if ([string]::IsNullOrWhiteSpace($text)) { throw 'empty text' }

$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(
  44100,
  [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,
  [System.Speech.AudioFormat.AudioChannel]::Mono
)

$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  if ($Voice -ne '') {
    $available = @($s.GetInstalledVoices() | ForEach-Object { $_.VoiceInfo.Name })
    if ($available -contains $Voice) {
      $s.SelectVoice($Voice)
    } else {
      # fall back to the first zh-CN voice
      $zh = @($s.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.Name -like 'zh*' } | Select-Object -First 1)
      if ($zh.Count -gt 0) { $s.SelectVoice($zh[0].VoiceInfo.Name) }
    }
  }
  $s.Rate = $Rate
  $s.Volume = 100
  $s.SetOutputToWaveFile($Out, $fmt)
  $s.Speak($text)
} finally {
  $s.Dispose()
}
Write-Output "OK"
