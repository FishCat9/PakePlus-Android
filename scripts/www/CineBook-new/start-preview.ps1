$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Net

$root = (Resolve-Path -LiteralPath $PSScriptRoot).Path
$basePort = 4174
$port = $basePort
$listener = $null
for ($offset = 0; $offset -lt 10; $offset++) {
  $tryPort = $basePort + $offset
  try {
    $candidate = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Any, $tryPort)
    $candidate.Start()
    $listener = $candidate
    $port = $tryPort
    break
  } catch {
    $listener = $null
  }
}
if ($null -eq $listener) {
  Write-Host "端口 4174-4183 全部被占用，请关闭一些预览窗口后重试。" -ForegroundColor Red
  Read-Host '按回车退出'
  exit 1
}

$loopbackUrl = 'http://127.0.0.1:' + $port + '/'
$lanAddresses = @()
try {
  $lanAddresses = [System.Net.Dns]::GetHostEntry([System.Net.Dns]::GetHostName()).AddressList |
    Where-Object { $_.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetwork -and -not $_.IsLoopback } |
    ForEach-Object { $_.IPAddressToString } |
    Select-Object -Unique
} catch {
  $lanAddresses = @()
}

Write-Host ('CineBook 新版测试服务器已启动（端口 ' + $port + '，与旧版 4173 互不干扰）。')
Write-Host ('电脑访问：' + $loopbackUrl)
if ($lanAddresses.Count -gt 0) {
  foreach ($address in $lanAddresses) {
    Write-Host ('手机访问：http://' + $address + ':' + $port + '/')
  }
} else {
  Write-Host '手机访问：请在电脑运行 ipconfig，查看无线局域网 IPv4 地址。'
}
Write-Host '手机和电脑必须连接同一个 WiFi。首次运行如出现 Windows 防火墙提示，请允许“专用网络”访问。'
Write-Host '关闭此窗口或按 Ctrl+C 可停止服务器。'
try { Start-Process $loopbackUrl } catch { Write-Host ('请手动打开：' + $loopbackUrl) }

function Get-MimeType([string]$extension) {
  switch ($extension.ToLowerInvariant()) {
    '.html' { return 'text/html; charset=utf-8' }
    '.css'  { return 'text/css; charset=utf-8' }
    '.js'   { return 'text/javascript; charset=utf-8' }
    '.json' { return 'application/json; charset=utf-8' }
    '.svg'  { return 'image/svg+xml' }
    '.png'  { return 'image/png' }
    '.jpg'  { return 'image/jpeg' }
    '.jpeg' { return 'image/jpeg' }
    '.webp' { return 'image/webp' }
    '.zip'  { return 'application/zip' }
    '.md'   { return 'text/markdown; charset=utf-8' }
    default  { return 'application/octet-stream' }
  }
}

function Write-HttpResponse($stream, [int]$statusCode, [string]$statusText, [string]$mimeType, [byte[]]$body) {
  $eol = [char]13 + [char]10
  $header = 'HTTP/1.1 ' + $statusCode + ' ' + $statusText + $eol
  $header += 'Content-Type: ' + $mimeType + $eol
  $header += 'Content-Length: ' + $body.Length + $eol
  $header += 'Cache-Control: no-cache' + $eol
  $header += 'Connection: close' + $eol + $eol
  $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($header)
  $stream.Write($headerBytes, 0, $headerBytes.Length)
  $stream.Write($body, 0, $body.Length)
}

try {
  while ($true) {
    $client = $listener.AcceptTcpClient()
    try {
      $stream = $client.GetStream()
      $reader = New-Object System.IO.StreamReader($stream)
      $requestLine = $reader.ReadLine()
      while ($true) {
        $line = $reader.ReadLine()
        if ($null -eq $line -or $line -eq '') { break }
      }
      if (-not $requestLine) { continue }

      $parts = $requestLine.Split(' ')
      if ($parts.Length -lt 2) { continue }
      $rawPath = $parts[1].Split('?')[0]
      $decodedPath = [System.Uri]::UnescapeDataString($rawPath).Replace('/', [System.IO.Path]::DirectorySeparatorChar)
      if ($decodedPath -eq [System.IO.Path]::DirectorySeparatorChar) {
        $decodedPath = [System.IO.Path]::Combine($decodedPath, 'index.html')
      }

      $candidate = [System.IO.Path]::GetFullPath((Join-Path $root $decodedPath.TrimStart([System.IO.Path]::DirectorySeparatorChar)))
      $insideRoot = $candidate.StartsWith($root, [System.StringComparison]::OrdinalIgnoreCase)
      $exists = $insideRoot -and [System.IO.File]::Exists($candidate)

      if (-not $exists) {
        Write-HttpResponse $stream 404 'Not Found' 'text/plain; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('Not Found'))
        continue
      }

      $bytes = [System.IO.File]::ReadAllBytes($candidate)
      $mime = Get-MimeType ([System.IO.Path]::GetExtension($candidate))
      Write-HttpResponse $stream 200 'OK' $mime $bytes
    } catch {
      Write-Warning $_
    } finally {
      $client.Close()
    }
  }
} finally {
  $listener.Stop()
}
