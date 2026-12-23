@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
cd /d "%~dp0" || goto :fail
if not exist ".git" goto :folder
where git >nul 2>nul || goto :nogit
set "REPO=https://github.com/Busya228/wisebase-desktop.git"
set "FILES=.github/workflows/release.yml .gitignore ARCHIVE-RU.md RELEASE_NOTES.md app/index.html app/sw.js app/vault.js main.js package-lock.json package.json publish-update.bat supabase/08_archive.sql supabase/tests/archive.sql test/archive.js scripts/verify-release-files.js test/release-files.js README.md"
echo WiseBase CRM - публикация для Windows x64
echo Назначение: %REPO%  ветка main
git symbolic-ref --quiet --short HEAD
if errorlevel 1 goto :branch
powershell.exe -NoProfile -NonInteractive -Command "$b=git branch --show-current; if($LASTEXITCODE -ne 0 -or $b -cne 'main'){exit 1}; exit 0"
if errorlevel 1 goto :branch
rem Use a fixed HTTPS destination. Validate both effective URLs without printing private settings.
powershell.exe -NoProfile -NonInteractive -Command "$u=$env:REPO; $f=@(git ls-remote --get-url $u); if($LASTEXITCODE -ne 0 -or $f.Count -ne 1 -or $f[0] -cne $u){exit 1}; $null=git config --get-regexp '^url\..*\.(insteadof|pushinsteadof)$'; if($LASTEXITCODE -ne 1){exit 1}; exit 0"
if errorlevel 1 goto :url
for %%F in (%FILES%) do if not exist "%%F" (
 echo Отсутствует %%F
 goto :folder
)
git var GIT_AUTHOR_IDENT >nul || goto :fail
git var GIT_COMMITTER_IDENT >nul || goto :fail
echo Проверяю текущую версию GitHub...
git fetch --no-tags "%REPO%" refs/heads/main || goto :fail
git merge-base --is-ancestor FETCH_HEAD HEAD || goto :diverged
git diff --cached --quiet
if errorlevel 1 goto :staged
echo Локальные коммиты для отправки:
git --no-pager log --oneline FETCH_HEAD..HEAD || goto :fail
git status --short -- %FILES% || goto :fail
git add --dry-run -- %FILES% || goto :fail
git diff --quiet FETCH_HEAD HEAD
if errorlevel 1 goto :ask
git diff --quiet HEAD -- %FILES%
if errorlevel 1 goto :ask
git ls-files --error-unmatch -- %FILES% >nul 2>nul
if errorlevel 1 goto :ask
echo Все изменения из списка уже на GitHub. Проверьте Actions.
goto :actions
:ask
echo Проверьте список выше. Отправка в main запускает выпуск для сотрудников.
choice /c 12 /n /m "1 - отправить в Busya228/wisebase-desktop, 2 - отменить: "
if not "%errorlevel%"=="1" goto :stop
git add -- %FILES% || goto :fail
git diff --cached --quiet
if errorlevel 2 goto :fail
if not errorlevel 1 goto :send
git commit -m "WiseBase CRM: Windows x64 release" --only -- %FILES%
if errorlevel 1 goto :unstage
:send
git push "%REPO%" HEAD:refs/heads/main
if errorlevel 1 goto :retry
powershell.exe -NoProfile -NonInteractive -Command "$h=git rev-parse HEAD; $r=git ls-remote $env:REPO refs/heads/main; if($LASTEXITCODE -ne 0 -or !$r -or ($r -split '\s+')[0] -ne $h){exit 1}; Write-Host ('GitHub main = '+$h); exit 0"
if errorlevel 1 goto :uncertain
echo Коммит подтверждён на GitHub. Дождитесь успешного publish в Actions.
:actions
start "" "https://github.com/Busya228/wisebase-desktop/actions"
goto :done
:unstage
git restore --staged -- %FILES%
goto :fail
:retry
echo Git не подтвердил отправку. Коммит сохранён, повторите после устранения ошибки.
goto :done
:uncertain
echo Отправка выполнена, но сверить main не удалось. Проверьте Actions.
goto :actions
:folder
echo Поместите этот BAT с заменой в WiseBase-release рядом с main.js и app.
goto :fail
:nogit
echo Git не найден в PATH.
goto :fail
:branch
echo Требуется ветка main и Windows PowerShell.
goto :fail
:url
echo Git меняет адрес репозитория или проверка PowerShell не прошла.
goto :fail
:staged
echo В индексе уже есть изменения. Автоматический коммит остановлен.
git diff --cached --stat
goto :fail
:diverged
echo В main уже есть другие изменения. Требуется сверка.
:fail
echo Отправка не выполнена. Сохраните сообщение выше.
goto :done
:stop
echo Отменено.
:done
pause
endlocal
