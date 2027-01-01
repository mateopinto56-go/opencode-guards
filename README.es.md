[English](README.md) | Español

# opencode-guards

> **OpenCode 2 necesita la v0.3.0 o posterior, y su propia línea en `opencode.json`** ([Instalación](#instalación)). No carga la v0.2.3 ni las anteriores, así que allí esas no bloquean nada. Mira tu versión con `opencode --version`.

Una red de seguridad para [OpenCode](https://opencode.ai) 1 y 2, no un aislamiento: una vez añadida a `opencode.json`, puede frenar `rm`, `git push` forzado y la lectura de `.env` antes de que se ejecuten ([Límites](#límites)).

![Terminal, en inglés: las reglas responden BLOCKED a rm -rf ~/Documents, git push --force origin main y cat .env, y allowed a npm test](docs/demo.gif)

La grabación pregunta a las reglas de fábrica por cuatro órdenes, como texto. No se ejecuta nada. Para repetirla, con Node 20 o posterior:

```sh
git clone https://github.com/mateopinto56-go/opencode-guards.git && cd opencode-guards
node examples/ask.mjs 'rm -rf ~/Documents' 'git push --force origin main' 'cat .env' 'npm test'
```

## Qué puede frenar

- `rm`, `rmdir` y `unlink` (propone `safe-trash`, que no viene incluido);
- `git push` forzado (cualquier remoto y rama, incluido `--force-with-lease`);
- leer o enviar `.env`, `id_rsa`, `.pem`, `.p12` y `credentials.json`. Otras llaves, como `id_ed25519`, **no** están cubiertas si no las añades a `secretPatterns`, [conservando las de fábrica](#configuración);
- escrituras en rutas protegidas. Por defecto se frenan las escrituras habituales en su propia carpeta y en la configuración de OpenCode.

Un agente todavía puede esquivarlo, por ejemplo con un script ([Límites](#límites)). Una persona puede permitir una acción bloqueada, pero nunca una ruta protegida, con un [archivo de permiso](#configuración).

## Instalación

```sh
npm install --allow-git=root 'github:mateopinto56-go/opencode-guards#v0.3.1'
```

Ejecútala en la carpeta raíz de tu proyecto. Necesita git, pero no pide cuenta. npm 12 necesita `--allow-git=root` para esto. Después añade el plugin a tu `opencode.json`; hasta que lo hagas y reinicies OpenCode no bloquea nada.

OpenCode 2 (probado con la 2.6.7) pide la carpeta, en `plugins`:

```json
{ "plugins": ["./node_modules/@mateopinto56-go/opencode-guards"] }
```

OpenCode 1 (1.18.29 o posterior) pide el archivo, en `plugin`:

```json
{ "plugin": ["./node_modules/@mateopinto56-go/opencode-guards/src/index.js"] }
```

Si clonaste el repositorio, usa la ruta a esa carpeta o, en OpenCode 1, a su `src/index.js`. Requiere Node 20+, sin otras dependencias.

Cada versión se publica también en GitHub Packages. El registro pide iniciar sesión incluso para paquetes públicos: usa tu usuario de GitHub y, como contraseña, un token personal (classic) con `read:packages` ([documentación de GitHub](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-npm-registry)).

```sh
npm login --scope=@mateopinto56-go --auth-type=legacy --registry=https://npm.pkg.github.com
npm install --@mateopinto56-go:registry=https://npm.pkg.github.com @mateopinto56-go/opencode-guards
```

Las rutas de `opencode.json` son las mismas.

Para quitarlo, borra tú esa línea de `opencode.json`, porque el plugin protege ese archivo por defecto. Después reinicia OpenCode y ejecuta `npm uninstall @mateopinto56-go/opencode-guards`.

## Configuración

- Define `OPENCODE_GUARDS_CONFIG` con un archivo JSON (ver `examples/guards.config.example.json`). Una lista de tu archivo sustituye a la de fábrica, no se suma a ella: conserva las entradas que quieras mantener.
- El push forzado se bloquea en todas las ramas; no se configura por rama.
- Si `OPENCODE_GUARDS_CONFIG` apunta a un archivo que no existe, toda llamada a una herramienta falla hasta corregirlo.
- Para una excepción puntual define `OPENCODE_GUARDS_PERMIT` con un archivo que contenga `{"rule":"delete","expires":HORA}`; se renombra tras el primer uso.
- Define las dos variables antes de abrir OpenCode; el archivo del permiso puede crearse después.
- OpenCode 2 trabaja desde un servicio de fondo. Cuando ya está abierto, [no recibe las variables de tu terminal](https://opencode.ai/docs/troubleshooting) (en inglés), y sin ellas valen las reglas de fábrica: pon cada una con `opencode service set env NOMBRE VALOR` y después ejecuta `opencode service restart`. Siempre que ese servicio no esté abierto, `opencode run` lee las variables de tu terminal: ponlas también ahí.
- `HORA` es un número, tiempo Unix en milisegundos: `node -p "Date.now() + 600000"` da el de dentro de diez minutos.

## Ejemplo

La ruta del `import` de abajo es relativa: ejecuta el fragmento desde la raíz del repositorio clonado.

```js
import { evaluate } from "./src/rules.js";
evaluate("bash", { command: "git push --force origin main" });
// { block: true, rule: "force-push", reason: "force push is blocked (any remote, any branch, including --force-with-lease)" }
```

## Límites

**No es un aislamiento:** lee el texto de la orden, no lo que hace un programa cuando ya se ejecuta. Úsalo como una capa más: combínalo con los permisos nativos de OpenCode (reglas de preguntar/denegar para herramientas y comandos) y ejecuta el trabajo no confiable dentro de un sandbox (contenedor, máquina virtual o usuario restringido).

Qué cubre:

- Prefijos: `sudo`, `doas`, `env`, `command`, `nice`, `ionice`, `chrt`, `xargs`, `time`, `nohup`, `timeout`, `stdbuf`, `caffeinate`, `flock`, `watch` y `parallel`.
- Palabras reservadas de la shell (`if`, `then`, `do`, `while`, `{ }`, `!`, `case`...), para revisar cada comando del cuerpo, y rutas de ejecutables.
- Comandos dentro de comandos: `$( )`, comillas inversas, `( )`, `bash -c`/`sh -c`/`zsh -c`/`dash -c` (también con `--`), `eval`, here-strings y heredocs que alimentan una shell.
- Borrados: `find -delete` y `-exec rm`, `git clean`, `git rm -r`, `rsync --delete` y sus variantes.
- Cualquier `git push` forzado o destructivo: `--force`, `--force-with-lease`, `+ref`, `--mirror`, `--prune`, `--delete`, `:rama`; también `git -C x push`, cualquier remoto.
- Lectores y copiadores de archivos secretos, y cualquier comando que reciba un archivo secreto, salvo `ls`, `stat`, `test`, `[` y `git check-ignore`.
- Redirecciones (`>`, `>>`) y escritores hacia rutas protegidas (se resuelven rutas relativas y `..`, y se siguen los enlaces simbólicos).
- Código en línea de `python`/`node`/`ruby`/`perl`/`php`/`deno` que escribe en una ruta protegida.
- Las herramientas read, grep, glob, write, edit y apply_patch del agente (cada ruta de un parche: Add, Update, Delete y Move to).

El archivo del permiso, el archivo `OPENCODE_GUARDS_CONFIG`, la carpeta del plugin, el `service.json` donde OpenCode 2 guarda las variables de su servicio, `opencode.json`, `opencode.jsonc`, `.opencode` y `~/.config/opencode` quedan protegidos por defecto; definir `protectedPaths` en tu configuración sustituye esos cuatro últimos valores (el permiso, la configuración y el plugin siguen protegidos). Un permiso nunca anula un bloqueo de ruta protegida.

Saltos conocidos que quedan:
- Programas que leen o borran por su cuenta: scripts (`bash script.sh`, `make`, scripts de paquetes), `python script.py`, binarios compilados, editores, alias y ganchos de `git`.
- **Solo se desenvuelven los envoltorios y herramientas listados arriba.** Cualquier otro (`strace`, `ssh host cmd`, `docker run`, variantes de `find ... -exec` no mostradas, ejecutores propios) no se inspecciona.
- **Algunas opciones de un envoltorio de la lista esconden la orden, y no se bloquea.** Pasa con una opción larga que lleva su valor en la palabra siguiente (`sudo --user root rm x`, `timeout --signal KILL 5 rm x`) y con opciones cortas escritas juntas (`sudo -nu root rm x`, `xargs -0n 1 rm`). En GNU `parallel` no se revisan los valores que van detrás de `:::` ni las líneas de un heredoc: `parallel ::: 'rm x'` y `parallel cat ::: .env` pasan. Estamos en ello.
- **Un script guardado en un archivo** puede hacer todo lo que el agente podría escribir ahí, incluso editar el permiso, la configuración o el plugin. Escribir el archivo no se bloquea salvo que su ruta esté protegida, y ejecutarlo es opaco para este plugin.
- **El código de un intérprete** (`-c`, `-e` o la entrada estándar: heredoc, here-string, pipe) solo se detecta por palabras clave: un borrado (`os.remove`, `rmSync`, ...) o una ruta protegida junto a una palabra de escritura. El código armado en tiempo de ejecución, o leído de un archivo, no se ve. Solo se leen las formas habituales de escribir la orden; otras pasan, por ejemplo `| timeout 5 python3` o `python3 2>&1 <<< "código"`.
- Ofuscación que el analizador no resuelve: variables (`$CMD x`), escapes `$'...'`, construir cadenas, `echo 'rm x' | sh`, comandos decodificados desde base64, nombres de comando leídos de archivos.
- **Comodines y llaves fuera de la posición del comando** (`cat .en?`, `> perm*.json`) no se expanden; solo se bloquea un comodín en la posición del comando (`/bin/r? x`, `{r,}m x`).
- **Escritores que no están en la lista.** Solo se revisan como escritores los listados (`tee`, `cp`, `mv`, `touch`, `truncate`, `install`, `ln`, `dd`, `rsync`, `chmod`, `chown`, `chgrp`, `sed -i`, `perl -i`, `curl -o`, `wget -O`). Los demás pasan: `sed w`, `awk` con redirección, `ditto`, `patch`, `git apply`, `git checkout` o `git restore` sobre los archivos del plugin.
- **Los destinos que son una carpeta solo se revisan en `cp`, `mv`, `rsync`, `ln`, `install`, `tar -C` y `unzip -d`** (último operando o valor de la opción).
- Con una carpeta como destino, otras herramientas, rutas indirectas y trucos con enlaces simbólicos pasan; renombrar la carpeta padre solo se revisa en `mv`.
- Un `cp` o `mv` escrito solo, con rutas simples y las opciones cortas `-f -i -n -v` (y `-p` en `cp`), se juzga por dónde cae cada archivo, así que `cp build/app.js .` y `cp opencode.json copia.json` pasan; con cualquier otra cosa en la línea (comillas, una variable, otra opción, una segunda orden) o con un `workdir` en la llamada queda la revisión estricta y puede frenar una inofensiva.
- Las carpetas y los enlaces se leen antes de que corra la orden; si algo los cambia entretanto, la respuesta puede ser incorrecta.
- **Casos sueltos:** alias, funciones de shell que reciben la orden (`f(){ "$@"; }; f rm x`), la primera orden tras `function f {` o `coproc f {` en el mismo renglón (`function f { rm x; }; f`), `git send-pack --force`, `git update-ref -d`, `rm$IFS./x`, otras mayúsculas en discos que no las distinguen, como los de macOS por defecto (`GIT push --force`, `OPENCODE.JSON`), `osascript`, `xcrun` y rutas de `apply_patch` con espacios.
- **Un comando que costaría demasiado revisar se bloquea** con la regla `depth`, por ejemplo decenas de `find -exec` anidados o muchos `cd` que cada shell lee de una forma. Un permiso no cubre este bloqueo; divide el comando.
- **El seguimiento de `cd`/`pushd` es lineal y aproximado.** Sigue los destinos literales en orden, también dentro de `sh -c`; los destinos que son variables, comodines, `cd -` o `popd` hacen que se bloqueen las escrituras relativas posteriores. No modela ramas ni el alcance de subshells (se supone que un `cd` dentro de `( )` persiste), y no ve una función o script de shell que cambie de directorio.
- **Los argumentos de lista de las herramientas del agente** se leen solo de las claves `filePaths`, `file_paths`, `paths` y `files`; otras formas no se inspeccionan.
- **Las cabeceras de un parche** se reconocen por línea (`*** Add/Update/Delete File:`, `*** Move to:`, con sangría o sin ella); no se ven rutas con saltos de línea ni escritas de otra forma.
- **Cualquier comando, opción de envoltorio o herramienta de archivos que no esté listado aquí puede cambiar de directorio o escribir archivos sin ser detectado; trata este plugin como una alarma, no como un sandbox**.
- Los cambios de directorio solo se entienden con `cd`, `pushd`, `env -C`/`--chdir` y `sudo -D`/`--chdir`, y con el `workdir` de la herramienta de consola (si es relativo, se prueba desde la carpeta del proyecto y desde la carpeta donde corre OpenCode); la extracción solo con `tar` y `unzip` (otras herramientas como `7z`, `cpio`, `ditto` o `bsdtar` no).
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
