# Controle financeiro pessoal

Primeira versão para uso pessoal e familiar, com perfis independentes, visual em preto e dourado e uma entrada com nome, sem pedir e-mail ou senha.

Ao abrir o endereço do projeto, a tela de boas-vindas pergunta seu nome. Depois de continuar, o resumo mostra uma saudação conforme o horário do aparelho. Os perfis novos começam com categorias prontas e **sem movimentações ou valores de demonstração**.

## Iniciar no computador

É necessário **Node.js 22.13 ou mais recente**, com npm. O projeto usa recursos nativos do Node.js e não precisa instalar dependências.

No Windows, abra `iniciar.cmd` nesta pasta. Você também pode abrir um terminal nesta pasta e executar:

```text
npm start
```

Em seguida, acesse [http://127.0.0.1:4173](http://127.0.0.1:4173) no navegador. Mantenha o servidor em execução durante o uso. Para encerrá-lo, pressione `Ctrl+C` no terminal.

## Perfis e sincronização

O nome serve para apresentar o perfil. **Ele não identifica o dono dos dados:** criar outro perfil com o mesmo nome cria uma conta separada.

Cada perfil recebe uma chave de acesso aleatória, usada pelo navegador para carregar e salvar seus dados no servidor. Na área **Meu perfil**, use **Copiar meu link** para obter seu link pessoal e usá-lo nos seus outros aparelhos. Quem tiver esse link pode acessar o perfil; compartilhe-o apenas entre seus próprios aparelhos.

Guarde seu link pessoal antes de limpar os dados do navegador ou mudar de aparelho. O navegador lembra a chave e os nomes dos perfis que você já abriu; os dados financeiros ficam no servidor. O link carrega a chave no trecho `#perfil=…`, lido pelo navegador e removido da barra de endereço após o acesso; esse trecho não é enviado ao servidor como parte do endereço. O servidor armazena apenas um resumo criptográfico da chave e não recupera perfis pesquisando nomes. Os backups contêm os dados financeiros e **não incluem a chave de acesso**.

Celular e computador sincronizam quando ambos acessam **o mesmo servidor** e usam o mesmo link pessoal. Quando dois aparelhos tentam salvar versões diferentes, o servidor preserva a alteração já salva e informa que é necessário carregar a versão atual. Use exportação de backup para manter uma cópia dos seus dados.

## Usar na mesma rede

O endereço padrão `127.0.0.1` abre somente no computador que executa o projeto. Para testar em outros aparelhos da mesma rede, inicie o servidor aceitando conexões da rede. No PowerShell, nesta pasta:

```powershell
$env:HOST = "0.0.0.0"
npm start
```

No celular, acesse `http://IP-DO-COMPUTADOR:4173`, substituindo `IP-DO-COMPUTADOR` pelo endereço local do computador, por exemplo `192.168.1.20`. O computador e o celular devem estar na mesma rede, com a porta liberada para essa rede. Use o endereço acessível pela rede ao obter seu link pessoal para outros aparelhos. O computador precisa continuar ligado e o servidor precisa permanecer em execução.

## Publicação e armazenamento

Esta entrega contém o código e o servidor local. **Nenhum serviço de hospedagem foi contratado, configurado ou publicado.** Para acessar pela internet, é necessário hospedar o servidor Node.js em um serviço que mantenha o processo funcionando, usar HTTPS e reservar armazenamento persistente para a pasta dos dados. Um endereço publicado deve ser o mesmo para todos os seus aparelhos.

As informações ficam em SQLite, na pasta `data/`, junto ao projeto. Essa pasta deve permanecer entre reinícios e novas versões. Serviços que apagam os arquivos locais a cada implantação precisam de um volume persistente ligado à pasta configurada em `DATA_DIR`.

Configurações opcionais:

| Variável | Padrão | Uso |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Interface de rede; `0.0.0.0` aceita conexões externas ao computador. |
| `PORT` | `4173` | Porta do servidor. |
| `DATA_DIR` | `data/` nesta pasta | Pasta persistente do banco SQLite. |

Exemplo no PowerShell:

```powershell
$env:HOST = "0.0.0.0"
$env:PORT = "4173"
$env:DATA_DIR = "D:\Dados\ControleFinanceiro"
npm start
```

## Verificar o projeto

```text
npm test
```

Os testes cobrem as regras financeiras e a comunicação com o servidor, incluindo separação entre perfis, atualização entre aparelhos, conflitos de versão, validação, proteção do acesso e persistência após reiniciar. Os testes do servidor criam bancos temporários e não alteram os dados de uso.

Os resultados e os fluxos conferidos desta entrega estão em [VERIFICACAO.md](VERIFICACAO.md).

## Organização do código

- `dist/index.html`, `dist/styles.css` e `dist/app.mjs`: telas, aparência e interação no navegador.
- `dist/model.mjs`: validação e regras de categorias, movimentações, recorrências e backups.
- `dist/client.mjs`: acesso por link pessoal e comunicação com o servidor.
- `server.mjs`: servidor HTTP e armazenamento SQLite.
- `tests/`: verificações automáticas.
- `data/`: dados de uso, excluídos do controle de versão.

O servidor limita requisições a 12,5 MB para permitir backups de até 12 MB com o envelope de sincronização. As chaves de acesso seguem em cabeçalhos de autorização; parâmetros na URL não concedem acesso pela API. Scripts são carregados do próprio projeto e as cores calculadas dos gráficos usam atributos de estilo permitidos pela política de conteúdo.
