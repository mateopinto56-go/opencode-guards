[English](README.md) | Español

# opencode-guards

> **OpenCode 2 no carga este plugin, así que allí no bloquea nada.** OpenCode 2.6.7 se salta la ruta del plugin indicada abajo y deja un aviso en su registro (`configured plugin path must be a directory`). [Los plugins escritos para la versión 1 no funcionan en la 2](https://opencode.ai/docs/build/plugins/migrate-v1/) (en inglés), y este está escrito para la 1 (1.18.29 o posterior). Mira la tuya con `opencode --version`.

Plugin pequeño y configurable de barreras de seguridad para [OpenCode](https://opencode.ai). Antes de ejecutar una herramienta puede bloquear:

- `rm` / `rmdir` / `unlink` (indicando una alternativa recuperable como `safe-trash`);
- `git push` forzado (cualquier remoto y rama, incluido `--force-with-lease`);
- leer o enviar archivos secretos (`.env`, llaves, volcados del llavero);
- escrituras en rutas protegidas.

Una persona puede permitir una acción bloqueada creando un archivo de permiso de un solo uso y con caducidad (nunca para rutas protegidas). Las escrituras al archivo del permiso, a la configuración, a la carpeta del plugin y a la propia configuración de OpenCode (`opencode.json`, `.opencode`, `~/.config/opencode`) se bloquean por defecto en write, edit, apply_patch, redirecciones y escritores *listados* de shell, y código en línea de intérpretes. Esto **reduce el riesgo** de que un agente se dé permiso a sí mismo; **no es una garantía absoluta** (ver Límites).

## Pruébalo con una sola orden

```sh
npm install --allow-git=root 'github:mateopinto56-go/opencode-guards#v0.2.3'
```

Ejecútala en la carpeta raíz de tu proyecto. Necesita git, pero no pide cuenta. npm 12 no instala desde GitHub sin `--allow-git=root`. La ruta del plugin queda en `./node_modules/@mateopinto56-go/opencode-guards/src/index.js`. Esto solo lo instala: no bloquea nada hasta que añadas esa ruta a `plugin` en tu `opencode.json`.

Para ver cómo responde una regla sin OpenCode, como en la grabación (solo evalúa el texto, no sube nada):

```sh
node --input-type=module -e 'import { evaluate } from "./node_modules/@mateopinto56-go/opencode-guards/src/rules.js"; console.log(evaluate("bash", { command: "git push --force origin main" }))'
```

![Terminal: se instala el paquete y una regla responde block: true al texto de un git push forzado](docs/demo.gif)

## Instalación

```sh
git clone https://github.com/mateopinto56-go/opencode-guards.git
```

Añade la ruta del plugin a tu configuración de OpenCode (ver `examples/opencode.example.json`). Requiere Node 20+, sin otras dependencias.

En `examples/opencode.example.json`, `./path/to/opencode-guards` es un marcador: cámbialo por la carpeta donde clonaste este repositorio.

Cada versión se publica también en GitHub Packages. El registro pide iniciar sesión incluso para paquetes públicos: usa tu usuario de GitHub y, como contraseña, un token personal (classic) con `read:packages` ([documentación de GitHub](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-npm-registry)).

```sh
npm login --scope=@mateopinto56-go --auth-type=legacy --registry=https://npm.pkg.github.com
npm install --@mateopinto56-go:registry=https://npm.pkg.github.com @mateopinto56-go/opencode-guards
```

La ruta del plugin queda en `./node_modules/@mateopinto56-go/opencode-guards/src/index.js`.

## Configuración

Define `OPENCODE_GUARDS_CONFIG` con un archivo JSON (ver `examples/guards.config.example.json`). Una lista de tu archivo sustituye a la de fábrica, no se suma a ella: conserva las entradas que quieras mantener. El push forzado se bloquea en todas las ramas; no se configura por rama. Si la variable apunta a un archivo que no existe, toda llamada a una herramienta falla hasta corregirlo. Para una excepción puntual define `OPENCODE_GUARDS_PERMIT` con un archivo que contenga `{"rule":"delete","expires":1900000000000}`; se renombra tras su primer uso. `expires` es un número: tiempo Unix en milisegundos.

## Ejemplo

La ruta del `import` de abajo es relativa: ejecuta el fragmento desde la raíz del repositorio clonado.

```js
import { evaluate } from "./src/rules.js";
evaluate("bash", { command: "git push --force origin main" });
// { block: true, rule: "force-push", reason: "force push is blocked (any remote, any branch, including --force-with-lease)" }
```

## Límites

Este plugin es una **red de seguridad basada en patrones, no un aislamiento**. Analiza el texto del comando; no puede ver lo que hace un programa una vez que se ejecuta. Úsalo como una capa más: combínalo con los permisos nativos de OpenCode (reglas de preguntar/denegar para herramientas y comandos) y ejecuta el trabajo no confiable dentro de un sandbox (contenedor, máquina virtual o usuario restringido).

Qué cubre: prefijos como `sudo`, `doas`, `env`, `command`, `nice`, `ionice`, `chrt`, `xargs`, `time`, `nohup`, `timeout`, `stdbuf`, `caffeinate`, `flock`, `watch` y `parallel`; palabras reservadas de la shell (`if`, `then`, `do`, `while`, `{ }`, `!`, `case`...) para revisar cada comando del cuerpo; rutas de ejecutables; `$( )`, comillas inversas, `( )`, `bash -c`/`sh -c`/`zsh -c`/`dash -c` (también con `--`), `eval`, here-strings y heredocs que alimentan una shell; `find -delete` y `-exec rm`; `git clean`; `git rm -r`; `rsync --delete` y sus variantes; cualquier `git push` forzado o destructivo (`--force`, `--force-with-lease`, `+ref`, `--mirror`, `--prune`, `--delete`, `:rama`; también `git -C x push`, cualquier remoto); lectores y copiadores de archivos secretos (y cualquier comando que reciba un archivo secreto, salvo `ls`, `stat`, `test`, `[` y `git check-ignore`); redirecciones (`>`, `>>`) y escritores hacia rutas protegidas (se resuelven rutas relativas y `..`, y se siguen los enlaces simbólicos); código en línea de `python`/`node`/`ruby`/`perl`/`php`/`deno` que escribe en una ruta protegida; y las herramientas read, grep, glob, write, edit y apply_patch del agente (cada ruta de un parche: Add, Update, Delete y Move to). El archivo del permiso, el archivo `OPENCODE_GUARDS_CONFIG`, la carpeta `src/` del plugin, `opencode.json`, `.opencode` y `~/.config/opencode` quedan protegidos por defecto; definir `protectedPaths` en tu configuración sustituye esos tres últimos valores (el permiso, la configuración y el plugin siguen protegidos). Un permiso nunca anula un bloqueo de ruta protegida.

Saltos conocidos que quedan:
- Programas que leen o borran por su cuenta: scripts (`bash script.sh`, `make`, scripts de paquetes), `python script.py`, binarios compilados, editores, alias y ganchos de `git`.
- **Solo se desenvuelven los envoltorios y herramientas listados arriba.** Cualquier otro (`strace`, `ssh host cmd`, `docker run`, variantes de `find ... -exec` no mostradas, ejecutores propios) no se inspecciona.
- **Un script guardado en un archivo** puede hacer todo lo que el agente podría escribir ahí, incluso editar el permiso, la configuración o el plugin. Escribir el archivo no se bloquea salvo que su ruta esté protegida, y ejecutarlo es opaco para este plugin.
- **El código de un intérprete** (`-c`, `-e` o la entrada estándar: heredoc, here-string, pipe) solo se detecta por palabras clave: un borrado (`os.remove`, `rmSync`, ...) o una ruta protegida junto a una palabra de escritura. El código armado en tiempo de ejecución, o leído de un archivo, no se ve. Solo se leen las formas habituales de escribir la orden; otras pasan, por ejemplo `| timeout 5 python3` o `python3 2>&1 <<< "código"`.
- Ofuscación que el analizador no resuelve: variables (`$CMD x`), escapes `$'...'`, construir cadenas, `echo 'rm x' | sh`, comandos decodificados desde base64, nombres de comando leídos de archivos.
- **Comodines y llaves fuera de la posición del comando** (`cat .en?`, `> perm*.json`) no se expanden; solo se bloquea un comodín en la posición del comando (`/bin/r? x`, `{r,}m x`).
- **Escritores que no están en la lista.** Solo se revisan como escritores los listados (`tee`, `cp`, `mv`, `touch`, `truncate`, `install`, `ln`, `dd`, `rsync`, `chmod`, `chown`, `chgrp`, `sed -i`, `perl -i`, `curl -o`, `wget -O`). Los demás pasan: `sed w`, `awk` con redirección, `ditto`, `patch`, `git apply`, `git checkout` o `git restore` sobre los archivos del plugin.
- **Los destinos que son una carpeta solo se revisan en `cp`, `mv`, `rsync`, `ln`, `install`, `tar -C` y `unzip -d`** (último operando o valor de la opción). Otras herramientas, rutas indirectas y trucos con enlaces simbólicos pasan; renombrar la carpeta padre solo se revisa en `mv`. Un `cp` o `mv` escrito solo, con rutas simples y las opciones cortas `-f -i -n -v` (y `-p` en `cp`), se juzga por dónde cae cada archivo, así que `cp build/app.js .` y `cp opencode.json copia.json` pasan; con cualquier otra cosa en la línea (comillas, una variable, otra opción, una segunda orden) o con un `workdir` en la llamada queda la revisión estricta y puede frenar una inofensiva. Las carpetas y los enlaces se leen antes de que corra la orden; si algo los cambia entretanto, la respuesta puede ser incorrecta.
- **Casos sueltos:** funciones y alias de shell, `git send-pack --force`, `git update-ref -d`, `rm${IFS}x`, `osascript`, `xcrun` y rutas de `apply_patch` con espacios.
- **Un comando que costaría demasiado revisar se bloquea** con la regla `depth`, por ejemplo decenas de `find -exec` anidados o muchos `cd` que cada shell lee de una forma. Un permiso no cubre este bloqueo; divide el comando.
- **El seguimiento de `cd`/`pushd` es lineal y aproximado.** Sigue los destinos literales en orden, también dentro de `sh -c`; los destinos que son variables, comodines, `cd -` o `popd` hacen que se bloqueen las escrituras relativas posteriores. No modela ramas ni el alcance de subshells (se supone que un `cd` dentro de `( )` persiste), y no ve una función o script de shell que cambie de directorio.
- **Los argumentos de lista de las herramientas del agente** se leen solo de las claves `filePaths`, `file_paths`, `paths` y `files`; otras formas no se inspeccionan.
- **Las cabeceras de un parche** se reconocen por línea (`*** Add/Update/Delete File:`, `*** Move to:`, con sangría o sin ella); no se ven rutas con saltos de línea ni escritas de otra forma.
- **Cualquier comando, opción de envoltorio o herramienta de archivos que no esté listado aquí puede cambiar de directorio o escribir archivos sin ser detectado; trata este plugin como una alarma, no como un sandbox**. Los cambios de directorio solo se entienden con `cd`, `pushd`, `env -C`/`--chdir` y `sudo -D`/`--chdir`, y con el `workdir` de la herramienta de consola (si es relativo, se prueba desde la carpeta del proyecto y desde la carpeta donde corre OpenCode); la extracción solo con `tar` y `unzip` (otras herramientas como `7z`, `cpio`, `ditto` o `bsdtar` no).
  (La extracción sin carpeta de destino también se bloquea en cualquier carpeta cuando hay un nombre protegido relativo como `opencode.json`, porque podría caer allí.)
- Mover o sobrescribir en vez de borrar (`mv x /dev/null`, truncar con `>` archivos no protegidos), y `git reset --hard` o `git checkout -- .`, que no se bloquean.
- Búsqueda recursiva sobre un directorio que contiene secretos (`grep -r KEY .`).
- Exfiltración por red de archivos cuyo nombre no parece secreto.

`.env.example` y cualquier nombre que empiece por `.env.` se bloquean **a propósito**: el patrón es amplio de forma deliberada. Acota `secretPatterns` en tu configuración si necesitas leer ejemplos.

## Pruebas

```sh
bash tests/run.sh
```

## Licencia

MIT, ver [LICENSE](LICENSE).

---

¿Lo quieres montado en tu equipo o negocio? → [Lo instalamos por ti](https://github.com/mateopinto56-go/agent-ops-toolkit/blob/main/docs/lo-instalamos.md?utm_source=github&utm_medium=readme&utm_campaign=opencode-guards)
