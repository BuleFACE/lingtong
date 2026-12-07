Add-Type -AssemblyName System.Drawing, System.Windows.Forms
$b = [System.Drawing.Bitmap]::new(2,2)
"ok $($b.Width)"
$b.Dispose()
