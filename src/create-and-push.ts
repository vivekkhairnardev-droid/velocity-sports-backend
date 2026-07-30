import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import https from 'https';

function createGithubRepo(username: string, token: string, repoName: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const postData = JSON.stringify({
      name: repoName,
      description: 'Backend API for VELOCITY Sports App using Express and Neon DB',
      private: false,
    });

    const options = {
      hostname: 'api.github.com',
      port: 443,
      path: '/user/repos',
      method: 'POST',
      headers: {
        'Authorization': `token ${token}`,
        'Accept': 'application/vnd.github.v3+json',
        'User-Agent': 'Antigravity-Agent',
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(postData)
      }
    };

    const req = https.request(options, (res) => {
      let body = '';
      res.on('data', (chunk) => body += chunk);
      res.on('end', () => {
        if (res.statusCode === 201) {
          try {
            const data = JSON.parse(body);
            resolve(data.html_url);
          } catch (e) {
            reject(new Error('Failed to parse response JSON'));
          }
        } else if (res.statusCode === 422) {
          resolve('ALREADY_EXISTS');
        } else {
          reject(new Error(`GitHub API returned status ${res.statusCode}: ${body}`));
        }
      });
    });

    req.on('error', (e) => reject(e));
    req.write(postData);
    req.end();
  });
}

async function run() {
  try {
    const credPath = '/home/vivek/.git-credentials';
    if (!fs.existsSync(credPath)) {
      throw new Error(`Git credentials file not found at ${credPath}`);
    }

    const credContent = fs.readFileSync(credPath, 'utf8').trim();
    let token = '';
    let username = '';

    const lines = credContent.split('\n');
    for (const line of lines) {
      if (line.includes('github.com')) {
        const match = line.match(/https?:\/\/([^:]+):([^@]+)@github\.com/);
        if (match) {
          username = decodeURIComponent(match[1]);
          token = decodeURIComponent(match[2]);
          break;
        }
      }
    }

    if (!token || !username) {
      throw new Error('Could not find GitHub credentials (username and token) in ~/.git-credentials');
    }

    console.log(`👤 Found GitHub username: ${username}`);
    
    const repoName = 'velocity-sports-backend';
    console.log(`🌐 Creating repository "${repoName}" on GitHub...`);
    
    const repoUrl = await createGithubRepo(username, token, repoName);
    if (repoUrl === 'ALREADY_EXISTS') {
      console.log(`ℹ️ Repository "${repoName}" already exists on GitHub.`);
    } else {
      console.log(`✅ Repository created successfully: ${repoUrl}`);
    }

    const backendDir = '/home/vivek/Downloads/running-app/backend';
    console.log(`🛠️ Initializing Git in ${backendDir}...`);
    
    const gitDir = path.join(backendDir, '.git');
    if (fs.existsSync(gitDir)) {
      console.log('🧹 Removing existing .git directory in backend to start fresh...');
      fs.rmSync(gitDir, { recursive: true, force: true });
    }

    execSync('git init', { cwd: backendDir, stdio: 'inherit' });
    execSync('git add .', { cwd: backendDir, stdio: 'inherit' });
    execSync('git commit -m "Initial commit of VELOCITY backend with Neon integration"', { cwd: backendDir, stdio: 'inherit' });
    execSync('git branch -M main', { cwd: backendDir, stdio: 'inherit' });
    
    const remoteUrl = `https://github.com/${username}/${repoName}.git`;
    console.log(`🔗 Adding remote origin: ${remoteUrl}`);
    execSync(`git remote add origin ${remoteUrl}`, { cwd: backendDir, stdio: 'inherit' });

    console.log('🚀 Pushing to GitHub...');
    execSync('git push -u origin main -f', { cwd: backendDir, stdio: 'inherit' });
    console.log('🎉 Push complete!');
  } catch (err: any) {
    console.error('❌ Error:', err.message);
    process.exit(1);
  }
}

run();
