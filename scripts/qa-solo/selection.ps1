# Only query descendants of the single product window named by this test.
# No desktop enumeration, browser debugging endpoint, clipboard or screenshot.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
$ae = [System.Windows.Automation.AutomationElement]
$scope = [System.Windows.Automation.TreeScope]::Descendants

function Invoke-ProductControl($item) {
    $window = $ae::FromHandle([IntPtr]::new([long]$item.hwnd))
    if ($null -eq $window -or $window.Current.ProcessId -ne $item.owner) { return 'missing' }
    $match = [System.Windows.Automation.PropertyCondition]::new($ae::NameProperty, [string]$item.label)
    if ($item.action -eq 'invoke' -or $item.action -eq 'toggle' -or $item.action -eq 'focus') {
        $kind = [System.Windows.Automation.ControlType]::Button
        if ($item.action -eq 'toggle') { $kind = [System.Windows.Automation.ControlType]::CheckBox }
        $type = [System.Windows.Automation.PropertyCondition]::new($ae::ControlTypeProperty, $kind)
        $match = [System.Windows.Automation.AndCondition]::new($match, $type)
    }
    $target = $window.FindFirst($scope, $match)
    if ($null -eq $target -and $item.action -eq 'contains') {
        # A review key may be combined with other static labels by WebView2.
        $all = $window.FindAll($scope, [System.Windows.Automation.Condition]::TrueCondition)
        foreach ($node in $all) {
            if ($node.Current.Name.Contains([string]$item.label)) { return 'yes' }
        }
    }
    if ($null -eq $target -or !$target.Current.IsEnabled) { return 'missing' }
    if ($item.action -eq 'find' -or $item.action -eq 'contains') { return 'yes' }
    $pattern = $null
    if ($target.TryGetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern, [ref]$pattern)) {
        try { $pattern.ScrollIntoView() } catch {}
    }
    if ($item.action -eq 'expand' -and $target.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$pattern)) {
        if ($pattern.Current.ExpandCollapseState -ne [System.Windows.Automation.ExpandCollapseState]::Expanded) {
            $pattern.Expand()
        }
        return 'yes'
    }
    if ($item.action -eq 'toggle' -and $target.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) {
        $pattern.Toggle()
        return 'yes'
    }
    if ($item.action -ne 'focus' -and $target.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
        $pattern.Invoke()
        return 'yes'
    }
    $target.SetFocus()
    [System.Threading.Thread]::Sleep(100)
    if ($target.Current.HasKeyboardFocus) { return 'focused' }
    return 'missing'
}

[Console]::WriteLine('ready')
while (($line = [Console]::ReadLine()) -ne $null) {
    try {
        $result = Invoke-ProductControl ($line | ConvertFrom-Json)
    } catch {
        # Window creation and teardown can invalidate an in-flight query.
        $result = 'missing'
    }
    [Console]::WriteLine([string]$result)
}
