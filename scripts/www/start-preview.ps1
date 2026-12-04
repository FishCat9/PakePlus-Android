$ErrorActionPreference = 'Stop'

function Start-CineBookServer {
  $root = (Resolve-Path -LiteralPath $PSScriptRoot).Path

  $listener = $null
  $port = 0
  for ($offset = 0; $offset -lt 10; $offset++) {
    $tryPort = 4174 + $offset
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
    Write-Host '端口 4174-4183 全部被占用，请先关掉其它预览窗口。' -ForegroundColor Red
    return
  }

  Write-Host ('CineBook 预览服务器已启动（端口 ' + $port + '）')
  $loopbackUrl = 'http://127.0.0.1:' + $port + '/'
  Write-Host ('电脑访问：' + $loopbackUrl)

  $lanAddresses = @()
  try {
    $lanAddresses = [System.Net.Dns]::GetHostEntry([System.Net.Dns]::GetHostName()).AddressList |
      Where-Object {
        $_.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetwork -and
        -not $_.IsLoopback -and
        $_.IPAddressToString -notlike '169.254.*'
      } |
      ForEach-Object { $_.IPAddressToString } |
      Select-Object -Unique
  } catch {
    $lanAddresses = @()
  }
  foreach ($address in $lanAddresses) {
    Write-Host ('手机访问：http://' + $address + ':' + $port + '/')
  }
  if ($lanAddresses.Count -eq 0) {
    Write-Host '手机访问：请在电脑运行 ipconfig 查看无线局域网 IPv4 地址。'
  }
  Write-Host '手机和电脑要连同一个 WiFi；防火墙弹窗请选“专用网络”。'
  Write-Host ''

  try { Start-Process $loopbackUrl } catch { }

  $worker = @'
param($client, $root)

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
    default { return 'application/octet-stream' }
  }
}

function Write-HttpResponse($stream, [int]$statusCode, [string]$statusText, [string]$mimeType, [byte[]]$body) {
  $eol = [char]13 + [char]10
  $header = 'HTTP/1.1 ' + $statusCode + ' ' + $statusText + $eol
  $header += 'Content-Type: ' + $mimeType + $eol
  $header += 'Content-Length: ' + $body.Length + $eol
  $header += 'Cache-Control: no-cache, no-store, must-revalidate' + $eol
  $header += 'Connection: close' + $eol + $eol
  $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($header)
  $stream.Write($headerBytes, 0, $headerBytes.Length)
  if ($body.Length -gt 0) {
    $stream.Write($body, 0, $body.Length)
  }
  $stream.Flush()
}

try {
  $client.ReceiveTimeout = 15000
  $stream = $client.GetStream()
  $stream.ReadTimeout = 15000
  $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::ASCII)

  $requestLine = $reader.ReadLine()
  if ([string]::IsNullOrWhiteSpace($requestLine)) { return }
  $line = $null
  do {
    $line = $reader.ReadLine()
  } while ($null -ne $line -and $line -ne '')

  $parts = $requestLine.Split(' ')
  if ($parts.Length -lt 2) { return }
  $rawPath = $parts[1].Split('?')[0]
  $decoded = [System.Uri]::UnescapeDataString($rawPath)
  $sep = [string][System.IO.Path]::DirectorySeparatorChar
  $decoded = $decoded.Replace('/', $sep)
  if ($decoded -eq $sep -or $decoded -eq '') {
    $decoded = $sep + 'index.html'
  }

  $trimChars = [char[]]@('/', '\')
  $candidate = [System.IO.Path]::GetFullPath((Join-Path $root $decoded.TrimStart($trimChars)))
  $insideRoot = $candidate.StartsWith($root, [System.StringComparison]::OrdinalIgnoreCase)
  $exists = $insideRoot -and [System.IO.File]::Exists($candidate)

  if (-not $exists) {
    Write-HttpResponse $stream 404 'Not Found' 'text/plain; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('Not Found'))
    return
  }

  $bytes = [System.IO.File]::ReadAllBytes($candidate)
  $mime = Get-MimeType ([System.IO.Path]::GetExtension($candidate))
  Write-HttpResponse $stream 200 'OK' $mime $bytes
} catch {
} finally {
  try { $client.Close() } catch { }
}
'@

  $pool = [runspacefactory]::CreateRunspacePool(1, 16)
  $pool.Open()
  $running = New-Object System.Collections.ArrayList
  try {
    while ($true) {
      $client = $listener.AcceptTcpClient()
      $ps = [powershell]::Create()
      $ps.RunspacePool = $pool
      [void]$ps.AddScript($worker).AddArgument($client).AddArgument($root)
      $handle = $ps.BeginInvoke()
      [void]$running.Add([pscustomobject]@{ Ps = $ps; Handle = $handle })

      if ($running.Count -gt 200) {
        $alive = New-Object System.Collections.ArrayList
        foreach ($item in $running) {
          if ($item.Handle.IsCompleted) {
            $item.Ps.EndInvoke($item.Handle)
            $item.Ps.Dispose()
          } else {
            [void]$alive.Add($item)
          }
        }
        $running = $alive
      }
    }
  } finally {
    try { $listener.Stop() } catch { }
    foreach ($item in $running) {
      try { $item.Ps.Dispose() } catch { }
    }
    try { $pool.Close() } catch { }
  }
}

try {
  Start-CineBookServer
} catch {
  Write-Host ''
  Write-Host '启动失败，原因：' -ForegroundColor Red
  Write-Host ($_.Exception.GetType().FullName + ': ' + $_.Exception.Message) -ForegroundColor Red
  Write-Host $_.ScriptStackTrace -ForegroundColor DarkGray
}
Write-Host ''
Read-Host '按回车关闭窗口'
